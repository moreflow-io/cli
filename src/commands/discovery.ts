import type { CommandContext } from '../command-context.js';
import { streamEveryItem } from '../cursor-pagination.js';
import { type ExitCode, exitCodes } from '../io.js';
import { callMetaOperation, type MetaInput, type PagedMetaOperationId } from '../meta-operations.js';
import { CliUsageError } from '../usage-error.js';

/** The paging options `find` and `modules` share with `call --all`. */
export type ListPagingOptions = {
  all: boolean;
  maxItems: number | undefined;
  cursor: string | undefined;
  limit: number | undefined;
};

/** Prints one page verbatim, or with --all every item on its own line. */
async function listPages<Id extends PagedMetaOperationId>(
  context: CommandContext,
  operationId: Id,
  input: Omit<MetaInput<Id>, 'cursor' | 'limit'>,
  options: ListPagingOptions,
  help: string
): Promise<ExitCode> {
  const pagedInput: MetaInput<Id> = {
    ...input,
    ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {})
  };
  if (options.all) return streamEveryItem(context, operationId, pagedInput, { maxItems: options.maxItems, help });
  if (options.maxItems !== undefined) throw new CliUsageError('--max-items applies only with --all.', help);
  const { body } = await callMetaOperation(context, operationId, pagedInput);
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}

export type FindOptions = ListPagingOptions & { module: string | undefined };

/** `moreflow find [query]`: ranked search over the operations this credential can see. */
export async function runFind(
  context: CommandContext,
  positionals: readonly string[],
  options: FindOptions
): Promise<ExitCode> {
  const query = positionals.join(' ').trim();
  const input = {
    ...(query ? { query } : {}),
    ...(options.module !== undefined ? { module: options.module } : {})
  };
  return listPages(context, 'operations.discovery.list', input, options, 'moreflow find --help');
}

/** `moreflow modules`: the operations.modules.list page, verbatim. */
export async function runModules(
  context: CommandContext,
  positionals: readonly string[],
  options: ListPagingOptions
): Promise<ExitCode> {
  if (positionals.length > 0) throw new CliUsageError('moreflow modules takes no arguments.', 'moreflow modules --help');
  return listPages(context, 'operations.modules.list', {}, options, 'moreflow modules --help');
}

export type DescribeOptions = { full: boolean; related: boolean };

/** `moreflow describe <operationId>`: the live operations.discovery.get contract, verbatim. */
export async function runDescribe(
  context: CommandContext,
  positionals: readonly string[],
  options: DescribeOptions
): Promise<ExitCode> {
  const [operationId, ...extra] = positionals;
  if (!operationId || extra.length > 0) {
    throw new CliUsageError('Name one operation: moreflow describe <operationId>.', 'moreflow describe --help');
  }
  const { body } = await callMetaOperation(context, 'operations.discovery.get', {
    id: operationId,
    ...(options.related || options.full ? { level: 2 } : {}),
    ...(options.full ? { include: ['output_schema' as const, 'platform_errors' as const] } : {})
  });
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}
