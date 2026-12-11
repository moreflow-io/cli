import { type ApiResponseMetadata, createIdempotencyKey, MoreflowApiErrorBase } from '@moreflow/api/transport';
import { type CommandContext, ReportedApiFailure } from '../command-context.js';
import { type ExitCode, exitCodes } from '../io.js';
import { streamEveryItem } from '../cursor-pagination.js';
import { readOperationInput } from '../operation-input.js';
import { describeCommand } from '../suggested-command.js';
import { CliUsageError } from '../usage-error.js';
import {
  ApprovalWaitStopped,
  defaultApprovalTimeoutSeconds,
  maxApprovalTimeoutSeconds,
  waitForApprovalDecision
} from './approval-wait.js';

const help = 'moreflow call --help';

export type CallOptions = {
  all: boolean;
  maxItems: number | undefined;
  confirm: boolean;
  idempotencyKey: string | undefined;
  approvalToken: string | undefined;
  /** On an agent approval, wait for the person's decision and run the approved retry once. */
  waitForApproval: boolean;
  approvalTimeoutSeconds: number | undefined;
};

function noticeDeprecation(context: CommandContext, operationId: string, metadata: ApiResponseMetadata) {
  if (metadata.deprecation === undefined) return;
  const { sunset } = metadata;
  context.io.err({
    type: 'notice',
    code: 'OPERATION_DEPRECATED',
    message: `${operationId} is deprecated${sunset ? ` and stops working on ${sunset}` : ''}.`,
    next: describeCommand(operationId, context.target)
  });
}

/** The agent approval a refused write carries, when it names its approval id. */
function pendingAgentApproval(error: unknown) {
  if (!(error instanceof ReportedApiFailure) || !(error.cause instanceof MoreflowApiErrorBase)) return undefined;
  const approval = error.cause.agentApproval;
  return approval?.approvalId !== undefined ? { ...approval, approvalId: approval.approvalId } : undefined;
}

/**
 * Sends the write; on CONFIRMATION_REQUIRED with an agent approval, waits for the person's decision
 * and sends the approved retry exactly once with its approval token and the same idempotency key.
 */
async function sendWaitingForApproval(
  context: CommandContext,
  send: (approvalToken: string | undefined) => ReturnType<CommandContext['call']>,
  options: CallOptions,
  retry: { operationId: string; input: Record<string, unknown>; idempotencyKey: string }
) {
  try {
    return await send(options.approvalToken);
  } catch (error) {
    const approval = pendingAgentApproval(error);
    if (!approval) throw error;
    const outcome = await waitForApprovalDecision(
      context,
      approval,
      options.approvalTimeoutSeconds ?? defaultApprovalTimeoutSeconds
    );
    if (outcome.kind === 'stopped') {
      throw new ApprovalWaitStopped({ code: outcome.code, message: outcome.message, ...retry, approval, target: context.target });
    }
    return send(approval.approvalToken);
  }
}

/**
 * `moreflow call <operationId> [input]`: one `POST /operations/<id>`. The
 * server validates the input, so an operation newer than this CLI works too.
 */
export async function runCall(
  context: CommandContext,
  positionals: readonly string[],
  options: CallOptions
): Promise<ExitCode> {
  const [operationId, inputArgument, ...extra] = positionals;
  if (!operationId) throw new CliUsageError('Name the operation to call: moreflow call <operationId> [input].', help);
  if (extra.length > 0) {
    throw new CliUsageError(
      'moreflow call takes one input argument. Quote the JSON object as a single argument.',
      help
    );
  }
  const input = await readOperationInput(inputArgument, context.io, help);
  if (Object.hasOwn(input, 'confirm')) {
    throw new CliUsageError(
      'confirm is not an operation input. Pass --confirm, and only after the person you act for approved this exact change.',
      help
    );
  }
  if (options.all) {
    if (options.confirm || options.approvalToken !== undefined || options.idempotencyKey !== undefined || options.waitForApproval) {
      throw new CliUsageError('--all reads every page of a list and cannot be combined with write options.', help);
    }
    return streamEveryItem(context, operationId, input, {
      maxItems: options.maxItems,
      help,
      onFirstPage: (metadata) => noticeDeprecation(context, operationId, metadata)
    });
  }
  if (options.maxItems !== undefined) throw new CliUsageError('--max-items applies only with --all.', help);
  if (options.waitForApproval && options.approvalToken !== undefined) {
    throw new CliUsageError(
      '--approval-token retries an already-approved write; --wait-for-approval waits for a pending one. Pass one of them.',
      help
    );
  }
  if (options.approvalTimeoutSeconds !== undefined && !options.waitForApproval) {
    throw new CliUsageError('--approval-timeout applies only with --wait-for-approval.', help);
  }
  if (options.approvalTimeoutSeconds !== undefined && options.approvalTimeoutSeconds > maxApprovalTimeoutSeconds) {
    throw new CliUsageError(`--approval-timeout is at most ${maxApprovalTimeoutSeconds} seconds.`, help);
  }

  const idempotencyKey = options.idempotencyKey ?? createIdempotencyKey();
  const send = (approvalToken: string | undefined) =>
    context.call(
      operationId,
      options.confirm ? { ...input, confirm: true } : input,
      { idempotencyKey, ...(approvalToken !== undefined ? { approvalToken } : {}) },
      input
    );
  const { body, metadata } = options.waitForApproval
    ? await sendWaitingForApproval(context, send, options, { operationId, input, idempotencyKey })
    : await send(options.approvalToken);
  noticeDeprecation(context, operationId, metadata);
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}
