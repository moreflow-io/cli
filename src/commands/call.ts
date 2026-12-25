import { type ApiResponseMetadata, createIdempotencyKey, MoreflowApiErrorBase } from '@moreflow/api/transport';
import { type CommandContext, ReportedApiFailure } from '../command-context.js';
import { streamEveryItem } from '../cursor-pagination.js';
import { type ExitCode, exitCodes } from '../io.js';
import { readOperationInput } from '../operation-input.js';
import { type ResultOptions, withResultOutput } from '../result-output.js';
import { callCommand, describeCommand } from '../suggested-command.js';
import { CliUsageError } from '../usage-error.js';
import {
  ApprovalWaitStopped,
  defaultApprovalTimeoutSeconds,
  maxApprovalTimeoutSeconds,
  waitForApprovalDecision,
} from './approval-wait.js';

const help = 'moreflow call --help';

export type CallOptions = ResultOptions & {
  meta: boolean;
  all: boolean;
  wait: boolean;
  cursor: string | undefined;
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
    next: describeCommand(operationId, context.target),
  });
}

/** The agent approval a refused write carries, when it names its approval id. */
function pendingAgentApproval(error: unknown) {
  if (!(error instanceof ReportedApiFailure) || !(error.cause instanceof MoreflowApiErrorBase)) return undefined;
  const approval = error.cause.agentApproval;
  if (approval?.state && approval.state !== 'pending') return undefined;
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
    if (!approval || (approval.idempotencyKey && approval.idempotencyKey !== retry.idempotencyKey)) throw error;
    const outcome = await waitForApprovalDecision(
      context,
      approval,
      options.approvalTimeoutSeconds ?? defaultApprovalTimeoutSeconds
    );
    if (outcome.kind === 'stopped') {
      throw new ApprovalWaitStopped({
        code: outcome.code,
        message: outcome.message,
        ...retry,
        approval,
        target: context.target,
      });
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
  if (options.cursor !== undefined) {
    if (!options.all) throw new CliUsageError('--cursor applies only with --all.', help);
    if (Object.hasOwn(input, 'cursor'))
      throw new CliUsageError('Supply cursor in the input or via --cursor, once.', help);
    input.cursor = options.cursor;
  }
  if (options.all) {
    if (options.wait) throw new CliUsageError('--wait cannot be combined with --all.', help);
    if (options.meta) throw new CliUsageError('--meta requires a single response. Omit --all.', help);
    if (
      options.confirm ||
      options.approvalToken !== undefined ||
      options.idempotencyKey !== undefined ||
      options.waitForApproval
    ) {
      throw new CliUsageError('--all reads every page of a list and cannot be combined with write options.', help);
    }
    return withResultOutput(context.io, options, help, (write) =>
      streamEveryItem(context, operationId, input, {
        write,
        maxItems: options.maxItems,
        help,
        onFirstPage: (metadata) => noticeDeprecation(context, operationId, metadata),
      })
    );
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
  return withResultOutput(context.io, options, help, async (write) => {
    const { body, metadata } = options.waitForApproval
      ? await sendWaitingForApproval(context, send, options, { operationId, input, idempotencyKey })
      : await send(options.approvalToken);
    noticeDeprecation(context, operationId, metadata);
    if (metadata.simulated) {
      context.io.err({
        type: 'notice',
        code: 'OPERATION_SIMULATED',
        message: 'Simulated operation. No external effect occurred.',
        simulatedEffectId: metadata.simulatedEffectId,
      });
    }
    if (metadata.idempotencyReplayed) {
      context.io.err({
        type: 'notice',
        code: 'OPERATION_REPLAYED',
        message: 'Stored result returned. The operation did not run again.',
      });
    }
    const finalResult = options.wait ? await waitForJob(context, { body, metadata }) : { body, metadata };
    await write(options.meta ? finalResult : finalResult.body);
    return exitCodes.ok;
  });
}

/** Pin the first read. Later responses can update status and cadence but never redirect polling. */
async function waitForJob(context: CommandContext, initial: { body: unknown; metadata: ApiResponseMetadata }) {
  const job = initial.metadata.jobFollowUp;
  if (!job) return initial;
  const deadline = context.io.now() + 30_000;
  let latest = initial;
  let progress = job;
  while (!job.terminalStatuses.includes(progress.status)) {
    const remaining = deadline - context.io.now();
    if (remaining <= 0) break;
    await context.io.sleep(Math.min(progress.pollAfterMs, remaining));
    const budget = deadline - context.io.now();
    if (budget <= 0) break;
    const signal = AbortSignal.timeout(budget);
    try {
      latest = await context.call(job.operationId, job.input, { readOnly: true, signal });
    } catch (error) {
      if (signal.aborted) break;
      throw error;
    }
    if (!latest.metadata.jobFollowUp) return latest;
    progress = latest.metadata.jobFollowUp;
  }
  if (!job.terminalStatuses.includes(progress.status)) {
    const target = { ...context.target, account: context.connection.targetAccount?.id ?? job.targetAccountId };
    context.io.err({
      type: 'notice',
      code: 'JOB_WAIT_TIMEOUT',
      message: 'The job was still active at the last read. Resume with the same status query.',
      next: callCommand(job.operationId, job.input, target) + ' --wait',
    });
  }
  return latest;
}
