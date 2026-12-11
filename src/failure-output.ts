import type { AgentApprovalDetails, ApiErrorCategory, MoreflowApiErrorBase } from '@moreflow/api/transport';
import { type ExitCode, exitCodes } from './io.js';
import type { OAuthError } from './oauth/authorization-server.js';
import type { StderrError } from './stderr-events.js';
import { callCommand, describeCommand, type InvocationTarget } from './suggested-command.js';
import type { CliUsageError } from './usage-error.js';

const exitCodeByCategory: Readonly<Record<ApiErrorCategory, ExitCode>> = {
  INVALID_ARGUMENT: exitCodes.invalidArgument,
  UNAUTHENTICATED: exitCodes.unauthenticated,
  PERMISSION_DENIED: exitCodes.permissionDenied,
  NOT_FOUND: exitCodes.notFound,
  ALREADY_EXISTS: exitCodes.conflict,
  FAILED_PRECONDITION: exitCodes.failedPrecondition,
  ABORTED: exitCodes.conflict,
  RESOURCE_EXHAUSTED: exitCodes.resourceExhausted,
  UNAVAILABLE: exitCodes.unavailable,
  INTERNAL: exitCodes.internal
};

/** What the failed command was, so the report can name the exact command to run next. */
export type FailedCall = {
  operationId: string;
  input: Record<string, unknown>;
  idempotencyKey?: string | undefined;
  hasToken: boolean;
  /** The browser-login profile the call used, when it used one. */
  oauthProfile?: string | undefined;
  /** The target flags of the invocation, repeated in every suggested command. */
  target: InvocationTarget;
};

export type FailureReport = {
  exitCode: ExitCode;
  /** Printed as the final `{ "type": "error", ... }` NDJSON line on stderr. */
  body: { error: StderrError; [field: string]: unknown };
};

/**
 * A refused confirmation is never turned into a ready-to-run command: the
 * person, not the caller, decides whether the write runs.
 */
function confirmationHint(error: MoreflowApiErrorBase, call: FailedCall): string {
  const repeat = `${callCommand(call.operationId, call.input, call.target)} --idempotency-key ${call.idempotencyKey ?? '<key>'}`;
  const approval = error.agentApproval;
  if (approval) {
    const where = approval.reviewUrl ?? approval.reviewPath ?? 'Moreflow';
    return `This write waits for the approval of the person who connected this agent. Ask them to approve it at ${where}, then run: ${repeat} --approval-token ${approval.approvalToken}`;
  }
  return `This write needs the explicit approval of the person you act for. Describe the exact change to them, and only after they approve run: ${repeat} --confirm`;
}

function hintFor(error: MoreflowApiErrorBase, call: FailedCall): string | undefined {
  if (error.code === 'CONFIRMATION_REQUIRED') return confirmationHint(error, call);
  if (error.category === 'UNAUTHENTICATED' && call.oauthProfile !== undefined) {
    return `The browser login of profile ${call.oauthProfile} is no longer accepted. Run moreflow auth login --profile ${call.oauthProfile}.`;
  }
  if (error.category === 'UNAUTHENTICATED' && !call.hasToken) {
    return 'No credential is configured. Run moreflow auth login to sign in through the browser, or moreflow auth login --with-token (or MOREFLOW_API_TOKEN) with an API token from Settings > Integrations > API tokens.';
  }
  const missing = error.recovery?.requiredFields ?? [];
  if (missing.length > 0 && error.recovery) {
    return `Add ${missing.join(', ')} to the input of the next command. ${describeCommand(error.recovery.operation, call.target)} shows what each field takes.`;
  }
  if (error.retryable && call.idempotencyKey) {
    return `The outcome may be unknown. Repeat the same command with --idempotency-key ${call.idempotencyKey} so a write that already ran is replayed, not run twice.`;
  }
  // An error no operation recovers (credential, scope, rate limit, idempotency) names its one next step here.
  return error.nextAction?.instruction;
}

/** The report for an API failure: the API's own error, unchanged, plus what to run next. */
export function apiFailureReport(error: MoreflowApiErrorBase, call: FailedCall): FailureReport {
  const recovery = error.code === 'CONFIRMATION_REQUIRED' ? undefined : error.recovery;
  const hint = hintFor(error, call);
  return {
    exitCode: exitCodeByCategory[error.category],
    body: {
      // The API's own error, with the category the exit code was picked from.
      error: { ...error.error, category: error.category },
      operationId: call.operationId,
      ...(error.status !== undefined ? { status: error.status } : {}),
      // The API error usually carries its request id; repeat it only when it came from the response header alone.
      ...(error.requestId !== undefined && error.error.requestId === undefined ? { requestId: error.requestId } : {}),
      ...(call.idempotencyKey !== undefined ? { idempotencyKey: call.idempotencyKey } : {}),
      ...(recovery ? { next: callCommand(recovery.operation, recovery.args ?? {}, call.target) } : {}),
      ...(hint !== undefined ? { hint } : {})
    }
  };
}

/** A CLI-originated error; its category picks the exit code like an API error's does. */
function cliFailure(error: StderrError, rest: Record<string, unknown> = {}): FailureReport {
  return { exitCode: exitCodeByCategory[error.category], body: { error, ...rest } };
}

export function usageFailureReport(error: CliUsageError): FailureReport {
  return {
    // A wrong command line keeps its own exit code, apart from an API's INVALID_ARGUMENT.
    exitCode: exitCodes.usage,
    body: { error: { code: 'CLI_USAGE', category: 'INVALID_ARGUMENT', message: error.message }, next: error.helpCommand }
  };
}

/** A failed browser login or token refresh: nothing was called with a rejected credential. */
export function oauthFailureReport(error: OAuthError): FailureReport {
  return cliFailure({
    code: `OAUTH_${error.code.toUpperCase()}`,
    category: error.code === 'network_error' ? 'UNAVAILABLE' : 'UNAUTHENTICATED',
    message: error.message
  });
}

/** The person cancelled a prompt: nothing was sent, and it exits with its ABORTED category's code like any error. */
export function cancelledFailureReport(error: Error): FailureReport {
  return cliFailure({ code: 'CLI_CANCELLED', category: 'ABORTED', message: error.message });
}

export function unexpectedFailureReport(error: unknown): FailureReport {
  return cliFailure({ code: 'CLI_INTERNAL', category: 'INTERNAL', message: error instanceof Error ? error.message : String(error) });
}

/** How a `--wait-for-approval` wait ended without an approval. */
export type ApprovalWaitEnd = {
  code: 'APPROVAL_WAIT_TIMEOUT' | 'APPROVAL_REJECTED' | 'APPROVAL_EXPIRED';
  message: string;
  operationId: string;
  input: Record<string, unknown>;
  idempotencyKey: string;
  approval: AgentApprovalDetails & { approvalId: string };
  target: InvocationTarget;
};

const approvalEndCategory: Readonly<Record<ApprovalWaitEnd['code'], ApiErrorCategory>> = {
  APPROVAL_WAIT_TIMEOUT: 'FAILED_PRECONDITION',
  APPROVAL_REJECTED: 'PERMISSION_DENIED',
  APPROVAL_EXPIRED: 'FAILED_PRECONDITION'
};

/**
 * The report of a stopped approval wait. It keeps the idempotency key and the
 * approval, so a resumed wait reuses the pending approval instead of creating another.
 */
export function approvalWaitFailureReport(end: ApprovalWaitEnd): FailureReport {
  const { approvalId, approvalToken, reviewUrl } = end.approval;
  const resume = `${callCommand(end.operationId, end.input, end.target)} --idempotency-key ${end.idempotencyKey}`;
  return cliFailure(
    {
      code: end.code,
      category: approvalEndCategory[end.code],
      message: end.message,
      details: { approvalId, approvalToken, ...(reviewUrl !== undefined ? { reviewUrl } : {}) }
    },
    {
      operationId: end.operationId,
      idempotencyKey: end.idempotencyKey,
      ...(end.code === 'APPROVAL_WAIT_TIMEOUT'
        ? {
            hint: `To keep waiting on the same approval, run: ${resume} --wait-for-approval. Once it is approved, ${resume} --approval-token ${approvalToken} runs it without a new approval.`
          }
        : {})
    }
  );
}
