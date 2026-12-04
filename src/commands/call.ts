import { createIdempotencyKey } from '@moreflow/api/transport';
import type { CommandContext } from '../command-context.js';
import { type ExitCode, exitCodes } from '../io.js';
import { readOperationInput } from '../operation-input.js';
import { CliUsageError } from '../usage-error.js';

const help = 'moreflow call --help';

export type CallOptions = {
  all: boolean;
  maxItems: number | undefined;
  confirm: boolean;
  idempotencyKey: string | undefined;
  approvalToken: string | undefined;
};

type CursorPage = { items: unknown[]; nextCursor: string | null };

function isCursorPage(body: unknown): body is CursorPage {
  if (typeof body !== 'object' || body === null) return false;
  const page = body as { items?: unknown; nextCursor?: unknown };
  return Array.isArray(page.items) && (page.nextCursor === null || typeof page.nextCursor === 'string');
}

function noticeDeprecation(context: CommandContext, operationId: string, headers: Headers) {
  if (!headers.has('deprecation')) return;
  const sunset = headers.get('sunset');
  context.io.err(
    JSON.stringify({
      notice: {
        code: 'OPERATION_DEPRECATED',
        message: `${operationId} is deprecated${sunset ? ` and stops working on ${sunset}` : ''}.`
      },
      next: `moreflow describe ${operationId}`
    })
  );
}

/** Follows `nextCursor` and prints every item on its own line, so a long list streams. */
async function callEveryPage(
  context: CommandContext,
  operationId: string,
  input: Record<string, unknown>,
  maxItems: number | undefined
): Promise<ExitCode> {
  let cursor = typeof input.cursor === 'string' ? input.cursor : undefined;
  let printed = 0;
  for (;;) {
    const pageInput = { ...input, ...(cursor !== undefined ? { cursor } : {}) };
    const { body, headers } = await context.call(operationId, pageInput);
    if (!isCursorPage(body)) {
      throw new CliUsageError(
        `${operationId} does not return pages ({ items, nextCursor }), so --all does not apply. Call it without --all.`,
        help
      );
    }
    if (printed === 0) noticeDeprecation(context, operationId, headers);
    for (const item of body.items) {
      if (maxItems !== undefined && printed >= maxItems) return exitCodes.ok;
      context.io.out(JSON.stringify(item));
      printed += 1;
    }
    if (body.nextCursor === null) return exitCodes.ok;
    cursor = body.nextCursor;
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
    if (options.confirm || options.approvalToken !== undefined || options.idempotencyKey !== undefined) {
      throw new CliUsageError('--all reads every page of a list and cannot be combined with write options.', help);
    }
    return callEveryPage(context, operationId, input, options.maxItems);
  }
  if (options.maxItems !== undefined) throw new CliUsageError('--max-items applies only with --all.', help);

  const idempotencyKey = options.idempotencyKey ?? createIdempotencyKey();
  const { body, headers } = await context.call(
    operationId,
    options.confirm ? { ...input, confirm: true } : input,
    { idempotencyKey, ...(options.approvalToken !== undefined ? { approvalToken: options.approvalToken } : {}) },
    input
  );
  noticeDeprecation(context, operationId, headers);
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}
