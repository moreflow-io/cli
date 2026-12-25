import type { AgentApprovalDetails } from '@moreflow/api/transport';
import type { CommandContext } from '../command-context.js';
import type { ApprovalWaitEnd } from '../failure-output.js';
import { callMetaOperation } from '../meta-operations.js';

/** Approvals expire after minutes, so the default wait covers their whole life. */
export const defaultApprovalTimeoutSeconds = 900;
export const maxApprovalTimeoutSeconds = 3600;
const firstPollMs = 1_000;
const pollStepMs = 1_000;
const maxPollMs = 4_000;

/** The wait ended without an approval: rejected, expired, or timed out. */
export class ApprovalWaitStopped extends Error {
  /** Everything the report needs to resume or explain the wait. */
  readonly end: ApprovalWaitEnd;

  constructor(end: ApprovalWaitEnd) {
    super(end.message);
    this.name = 'ApprovalWaitStopped';
    this.end = end;
  }
}

type WaitOutcome = { kind: 'approved' } | { kind: 'stopped'; code: ApprovalWaitEnd['code']; message: string };

/**
 * Polls `agent.approvals.get` with backoff until the person decides the approval, it expires,
 * or the timeout runs out. Progress goes to stderr as one JSON notice per state change.
 */
export async function waitForApprovalDecision(
  context: CommandContext,
  approval: AgentApprovalDetails & { approvalId: string },
  timeoutSeconds: number
): Promise<WaitOutcome> {
  const deadline = context.io.now() + timeoutSeconds * 1000;
  const where = approval.reviewUrl ?? approval.reviewPath ?? 'Moreflow';
  context.io.err({
    type: 'notice',
    code: 'APPROVAL_WAITING',
    message: `Waiting up to ${timeoutSeconds}s for the person who connected this agent to approve it at ${where}.`,
    approvalId: approval.approvalId,
  });
  let delay = firstPollMs;
  for (;;) {
    const remaining = deadline - context.io.now();
    if (remaining <= 0) {
      return {
        kind: 'stopped',
        code: 'APPROVAL_WAIT_TIMEOUT',
        message: `The approval was not decided within ${timeoutSeconds}s. Run the command in hint to keep waiting on the same approval, or ask the person to review it at ${where}.`,
      };
    }
    await context.io.sleep(Math.min(delay, remaining));
    delay = Math.min(delay + pollStepMs, maxPollMs);
    const { body } = await callMetaOperation(context, 'agent.approvals.get', { approvalId: approval.approvalId });
    const status = body?.status;
    if (status === 'approved') return { kind: 'approved' };
    if (status === 'rejected') {
      return {
        kind: 'stopped',
        code: 'APPROVAL_REJECTED',
        message: 'The person who connected this agent rejected this action. Do not retry it; ask them what to change.',
      };
    }
    if (status === 'expired') {
      return {
        kind: 'stopped',
        code: 'APPROVAL_EXPIRED',
        message:
          'The approval expired before it was used. Run the command again without --idempotency-key to request a new approval.',
      };
    }
  }
}
