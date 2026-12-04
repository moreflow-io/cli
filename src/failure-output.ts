import type { ApiErrorCategory, MoreflowApiErrorBase } from '@moreflow/api/transport';
import { type ExitCode, exitCodes } from './io.js';
import type { OAuthError } from './oauth/authorization-server.js';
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
};

export type FailureReport = {
  exitCode: ExitCode;
  /** Printed as one JSON line on stderr. */
  body: Record<string, unknown>;
};

/** Quotes one argument for a POSIX shell. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** The command that calls an operation with an input. */
export function callCommand(operationId: string, input: Record<string, unknown>): string {
  if (operationId === 'operations.discovery.get' && typeof input.id === 'string') {
    return `moreflow describe ${input.id}`;
  }
  const json = Object.keys(input).length > 0 ? ` ${shellQuote(JSON.stringify(input))}` : '';
  return `moreflow call ${operationId}${json}`;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * A refused confirmation is never turned into a ready-to-run command: the
 * person, not the caller, decides whether the write runs.
 */
function confirmationHint(error: MoreflowApiErrorBase, call: FailedCall): string {
  const repeat = `${callCommand(call.operationId, call.input)} --idempotency-key ${call.idempotencyKey ?? '<key>'}`;
  const approvalToken = stringField(error.details, 'approvalToken');
  if (approvalToken) {
    const where = stringField(error.details, 'reviewUrl') ?? stringField(error.details, 'reviewPath') ?? 'Moreflow';
    return `This write waits for the approval of the person who connected this agent. Ask them to approve it at ${where}, then run: ${repeat} --approval-token ${approvalToken}`;
  }
  return `This write needs the explicit approval of the person you act for. Describe the exact change to them, and only after they approve run: ${repeat} --confirm`;
}

function hintFor(error: MoreflowApiErrorBase, call: FailedCall): string | undefined {
  if (error.code === 'CONFIRMATION_REQUIRED') return confirmationHint(error, call);
  if (error.category === 'UNAUTHENTICATED' && call.oauthProfile !== undefined) {
    return `The browser login of profile ${call.oauthProfile} is no longer accepted. Run moreflow auth login --oauth --profile ${call.oauthProfile}.`;
  }
  if (error.category === 'UNAUTHENTICATED' && !call.hasToken) {
    return 'No credential is configured. Run moreflow auth login --oauth to sign in through the browser, or moreflow auth login (or MOREFLOW_API_TOKEN) with an API token from Settings > Integrations > API tokens.';
  }
  const missing = error.recovery?.requiredFields ?? [];
  if (missing.length > 0 && error.recovery) {
    return `Add ${missing.join(', ')} to the input of the next command. moreflow describe ${error.recovery.operation} shows what each field takes.`;
  }
  if (error.retryable && call.idempotencyKey) {
    return `The outcome may be unknown. Repeat the same command with --idempotency-key ${call.idempotencyKey} so a write that already ran is replayed, not run twice.`;
  }
  return undefined;
}

/** The report for an API failure: the API's own error, unchanged, plus what to run next. */
export function apiFailureReport(error: MoreflowApiErrorBase, call: FailedCall): FailureReport {
  const recovery = error.code === 'CONFIRMATION_REQUIRED' ? undefined : error.recovery;
  const hint = hintFor(error, call);
  return {
    exitCode: exitCodeByCategory[error.category],
    body: {
      error: error.error,
      operationId: call.operationId,
      ...(error.status !== undefined ? { status: error.status } : {}),
      // The API error usually carries its request id; repeat it only when it came from the response header alone.
      ...(error.requestId !== undefined && error.error.requestId === undefined ? { requestId: error.requestId } : {}),
      ...(call.idempotencyKey !== undefined ? { idempotencyKey: call.idempotencyKey } : {}),
      ...(recovery ? { next: callCommand(recovery.operation, recovery.args ?? {}) } : {}),
      ...(hint !== undefined ? { hint } : {})
    }
  };
}

export function usageFailureReport(error: CliUsageError): FailureReport {
  return {
    exitCode: exitCodes.usage,
    body: { error: { code: 'CLI_USAGE', message: error.message }, next: error.helpCommand }
  };
}

/** A failed browser login or token refresh: nothing was called with a rejected credential. */
export function oauthFailureReport(error: OAuthError): FailureReport {
  return {
    exitCode: error.code === 'network_error' ? exitCodes.unavailable : exitCodes.unauthenticated,
    body: { error: { code: `OAUTH_${error.code.toUpperCase()}`, message: error.message } }
  };
}

export function unexpectedFailureReport(error: unknown): FailureReport {
  return {
    exitCode: exitCodes.internal,
    body: {
      error: {
        code: 'CLI_INTERNAL',
        message: error instanceof Error ? error.message : String(error)
      }
    }
  };
}
