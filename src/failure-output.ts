import type { AgentApprovalDetails, ApiErrorCategory, ApiWireId, MoreflowApiErrorBase } from '@moreflow/api/transport';
import type { UploadTransferError } from './commands/upload.js';
import { type ExitCode, exitCodes } from './io.js';
import type { OAuthError } from './oauth/authorization-server.js';
import type { StderrError } from './stderr-events.js';
import { callCommand, describeCommand, type InvocationTarget, shellQuote, targetFlags } from './suggested-command.js';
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
  INTERNAL: exitCodes.internal,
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
  const approval = error.agentApproval;
  const repeat = `${callCommand(call.operationId, call.input, call.target)} --idempotency-key ${approval?.idempotencyKey ?? call.idempotencyKey ?? '<key>'}`;
  if (
    error.details.approvalCode ||
    error.details.approvalState ||
    ['expired', 'rejected'].includes(String(error.details.state))
  )
    return 'Stop. Do not retry or request a replacement approval automatically.';
  if (approval?.state === 'approved' && approval.idempotencyKey)
    return `Already approved. Retry the identical input with --idempotency-key ${approval.idempotencyKey} --approval-token ${approval.approvalToken}.`;
  if (approval) {
    const where = approval.reviewUrl ?? approval.reviewPath ?? 'Moreflow';
    return `This write waits for the approval of the person who connected this agent. Ask them to approve it at ${where}, stop on rejection or expiry. Only after approval run: ${repeat} --approval-token ${approval.approvalToken}`;
  }
  if (error.details.approvalId || error.details.approvalKind === 'agent_approval')
    return error.nextAction?.instruction ?? 'Stop and check the agent approval. --confirm cannot replace it.';
  return `This write needs the explicit approval of the person you act for. Describe the exact change to them, and only after they approve run: ${repeat} --confirm`;
}

function loginCommand(call: FailedCall): string {
  return `moreflow auth login${targetFlags({ ...call.target, profile: call.target.profile ?? call.oauthProfile })}`;
}

function hintFor(error: MoreflowApiErrorBase, call: FailedCall): string | undefined {
  if (error.details.requiresConsent === true) return error.message;
  if (error.code === 'VALIDATION_ERROR') return 'Correct the original input using error.details.fieldViolations.';
  if (error.code === 'CONFIRMATION_REQUIRED') return confirmationHint(error, call);
  if (error.category === 'UNAUTHENTICATED') {
    const reason = call.hasToken
      ? 'The credential was rejected. Check MOREFLOW_API_TOKEN and the active profile with moreflow doctor.'
      : 'No credential is configured. You can also supply MOREFLOW_API_TOKEN.';
    return `${reason} Run ${loginCommand(call)} to sign in through the browser, append --no-browser for device login, or use moreflow auth login --with-token for an API token. Run moreflow sandbox start only to create a disposable demo workspace.`;
  }
  const missing = error.recovery?.requiredFields ?? [];
  if (missing.length > 0 && error.recovery) {
    return `Add ${missing.join(', ')} to the operation input. ${describeCommand(error.recovery.operation, call.target)} shows what each field takes.`;
  }
  if (error.retryable && call.idempotencyKey) {
    return `The outcome may be unknown. Repeat the same command with --idempotency-key ${call.idempotencyKey} so a write that already ran is replayed, not run twice.`;
  }
  // Another browser login cannot add the operation, so name the login that can.
  if (error.details.requiredCredential === 'api_token' && error.nextAction) {
    return `${error.nextAction.instruction} Save that token with ${loginCommand(call)} --with-token.`;
  }
  // An error no operation recovers (credential, scope, rate limit, idempotency) names its one next step here.
  return error.nextAction?.instruction;
}

// Older servers can send a partial retry, even one with no fields marked missing.
function safeRecovery(error: MoreflowApiErrorBase, call: FailedCall) {
  const recovery = error.recovery;
  if (
    error.code === 'CONFIRMATION_REQUIRED' ||
    recovery?.requiredFields?.length ||
    (error.nextAction && error.nextAction.kind !== 'discover')
  )
    return null;
  if (error.code !== 'VALIDATION_ERROR') return recovery;
  if (
    recovery?.operation !== 'operations.discovery.get' ||
    recovery.requiredFields?.length ||
    recovery.args?.id !== call.operationId ||
    !/^[a-zA-Z][a-zA-Z0-9_.-]*$/u.test(call.operationId)
  )
    return null;
  return { operation: recovery.operation, args: { id: call.operationId } };
}

export function apiFailureReport(error: MoreflowApiErrorBase, call: FailedCall): FailureReport {
  const recovery = safeRecovery(error, call);
  const executable = error.details.requiresConsent !== true && recovery;
  const hint = hintFor(error, call);
  const next =
    error.category === 'UNAUTHENTICATED'
      ? loginCommand(call)
      : executable
        ? callCommand(executable.operation, executable.args ?? {}, call.target)
        : undefined;
  return {
    exitCode: exitCodeByCategory[error.category],
    body: {
      error: { ...error.error, category: error.category, ...(recovery !== error.recovery ? { recovery } : {}) },
      operationId: call.operationId,
      ...(error.status !== undefined ? { status: error.status } : {}),
      // The API error usually carries its request id; repeat it only when it came from the response header alone.
      ...(error.requestId !== undefined && error.error.requestId === undefined ? { requestId: error.requestId } : {}),
      ...(call.idempotencyKey !== undefined ? { idempotencyKey: call.idempotencyKey } : {}),
      ...(next ? { next } : {}),
      ...(hint !== undefined ? { hint } : {}),
    },
  };
}

export function paginationFailureReport(
  report: FailureReport,
  operationId: string,
  input: Record<string, unknown>,
  target: InvocationTarget,
  lastCursor: string,
  remaining: number | undefined
): FailureReport {
  if (report.body.error.code === 'VALIDATION_ERROR') return report;
  const { cursor: _cursor, ...filters } = input;
  const limit = remaining === undefined ? '' : ` --max-items ${remaining}`;
  const resume = `${callCommand(operationId, filters, target)} --all --cursor ${shellQuote(lastCursor)}${limit}`;
  const hint = [report.body.hint, `Resume with: ${resume}`].filter(Boolean).join(' ');
  return { ...report, body: { ...report.body, lastCursor, resume, hint } };
}

/** A CLI-originated error; its category picks the exit code like an API error's does. */
function cliFailure(error: StderrError, rest: Record<string, unknown> = {}): FailureReport {
  return { exitCode: exitCodeByCategory[error.category], body: { error, ...rest } };
}

export function usageFailureReport(error: CliUsageError): FailureReport {
  return {
    // A wrong command line keeps its own exit code, apart from an API's INVALID_ARGUMENT.
    exitCode: exitCodes.usage,
    body: {
      error: { code: 'CLI_USAGE', category: 'INVALID_ARGUMENT', message: error.message },
      next: error.helpCommand,
    },
  };
}

/** A failed browser login or token refresh: nothing was called with a rejected credential. */
export function oauthFailureReport(error: OAuthError): FailureReport {
  return cliFailure(
    {
      code: `OAUTH_${error.code.toUpperCase()}`,
      category: error.code === 'network_error' ? 'UNAVAILABLE' : 'UNAUTHENTICATED',
      message: error.message,
    },
    error.code === 'network_error' ? {} : { next: 'moreflow auth login --help' }
  );
}

/** The person cancelled a prompt: nothing was sent, and it exits with its ABORTED category's code like any error. */
export function cancelledFailureReport(error: Error): FailureReport {
  return cliFailure({ code: 'CLI_CANCELLED', category: 'ABORTED', message: error.message });
}

/** A presigned storage upload PUT failed (HTTP error, network error, or timeout). */
export function uploadTransferFailureReport(error: UploadTransferError): FailureReport {
  return cliFailure(
    {
      code: 'UPLOAD_TRANSFER_FAILED',
      category: 'UNAVAILABLE',
      message: error.message,
    },
    error.status !== undefined ? { status: error.status } : {}
  );
}

export function unexpectedFailureReport(error: unknown): FailureReport {
  return cliFailure({
    code: 'CLI_INTERNAL',
    category: 'INTERNAL',
    message: error instanceof Error ? error.message : String(error),
  });
}

/** How a `--wait-for-approval` wait ended without an approval. */
export type ApprovalWaitEnd = {
  code: 'APPROVAL_WAIT_TIMEOUT' | 'APPROVAL_REJECTED' | 'APPROVAL_EXPIRED';
  message: string;
  operationId: string;
  input: Record<string, unknown>;
  idempotencyKey: string;
  approval: AgentApprovalDetails & { approvalId: ApiWireId<'FlowApprovalId'> };
  target: InvocationTarget;
};

const approvalEndCategory: Readonly<Record<ApprovalWaitEnd['code'], ApiErrorCategory>> = {
  APPROVAL_WAIT_TIMEOUT: 'FAILED_PRECONDITION',
  APPROVAL_REJECTED: 'PERMISSION_DENIED',
  APPROVAL_EXPIRED: 'FAILED_PRECONDITION',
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
      details: { approvalId, approvalToken, ...(reviewUrl !== undefined ? { reviewUrl } : {}) },
    },
    {
      operationId: end.operationId,
      idempotencyKey: end.idempotencyKey,
      ...(end.code === 'APPROVAL_WAIT_TIMEOUT'
        ? {
            hint: `To keep waiting on the same approval, run: ${resume} --wait-for-approval. Once it is approved, ${resume} --approval-token ${approvalToken} runs it without a new approval.`,
          }
        : {}),
    }
  );
}
