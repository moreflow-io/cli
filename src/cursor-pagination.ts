import { type ApiResponseMetadata, MoreflowApiErrorBase } from '@moreflow/api/transport';
import { type CommandContext, ReportedApiFailure } from './command-context.js';
import { paginationFailureReport } from './failure-output.js';
import { type ExitCode, exitCodes } from './io.js';
import type { WriteResult } from './result-output.js';
import { CliUsageError } from './usage-error.js';

export type StreamItemsOptions = {
  write: WriteResult;
  maxItems: number | undefined;
  /** The `--help` hint a usage failure points to. */
  help: string;
  /** Sees the first page's response metadata, e.g. to report a deprecation once. */
  onFirstPage?: (metadata: ApiResponseMetadata) => void;
};

/**
 * `--all`: follows nextCursor and prints every item of every page on its own line, so a long list
 * streams. Stops after maxItems items when set.
 */
export async function streamEveryItem(
  context: CommandContext,
  operationId: string,
  input: Record<string, unknown>,
  options: StreamItemsOptions
): Promise<ExitCode> {
  let lastCursor: string | null | undefined;
  let printed = 0;
  let firstPage = true;
  try {
    for await (const { body, metadata } of context.iteratePages(operationId, input)) {
      if (firstPage) options.onFirstPage?.(metadata);
      firstPage = false;
      for (const item of body.items) {
        await options.write(item);
        printed += 1;
        if (options.maxItems !== undefined && printed >= options.maxItems) return exitCodes.ok;
      }
      lastCursor = body.nextCursor;
    }
  } catch (error) {
    if (lastCursor && error instanceof ReportedApiFailure) {
      const remaining = options.maxItems === undefined ? undefined : options.maxItems - printed;
      throw new ReportedApiFailure(
        paginationFailureReport(error.report, operationId, input, context.target, lastCursor, remaining),
        error.cause
      );
    }
    const notPaginated =
      error instanceof ReportedApiFailure &&
      error.cause instanceof MoreflowApiErrorBase &&
      error.cause.code === 'NOT_PAGINATED';
    if (notPaginated) {
      throw new CliUsageError(
        `${operationId} does not return pages ({ items, nextCursor }), so --all does not apply. Call it without --all.`,
        options.help
      );
    }
    throw error;
  }
  return exitCodes.ok;
}
