import type { CommandContext } from '../command-context.js';
import { streamEveryItem } from '../cursor-pagination.js';
import { type ExitCode, exitCodes } from '../io.js';
import { callMetaOperation, type MetaInput, type PagedMetaOperationId } from '../meta-operations.js';
import { type ResultOptions, withResultOutput } from '../result-output.js';
import { CliUsageError } from '../usage-error.js';

/** The paging options `find` and `modules` share with `call --all`. */
export type ListPagingOptions = ResultOptions & {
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
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  };
  return withResultOutput(context.io, options, help, async (write) => {
    if (options.all)
      return streamEveryItem(context, operationId, pagedInput, { write, maxItems: options.maxItems, help });
    if (options.maxItems !== undefined) throw new CliUsageError('--max-items applies only with --all.', help);
    const { body } = await callMetaOperation(context, operationId, pagedInput);
    await write(body);
    return exitCodes.ok;
  });
}

export type FindOptions = ListPagingOptions & {
  module: string | undefined;
  reachable: boolean | undefined;
  effect: string | undefined;
  kind: string | undefined;
  sandboxPolicy: string | undefined;
};

function filterValue<const T extends string>(
  flag: string,
  value: string | undefined,
  choices: readonly T[]
): T | undefined {
  if (value === undefined) return undefined;
  const match = choices.find((choice) => choice === value);
  if (!match) throw new CliUsageError(`--${flag} must be one of ${choices.join(', ')}.`, 'moreflow find --help');
  return match;
}

/** `moreflow find [query]`: ranked search over the operations this credential can see. */
export async function runFind(
  context: CommandContext,
  positionals: readonly string[],
  options: FindOptions
): Promise<ExitCode> {
  const query = positionals.join(' ').trim();
  const input = {
    reachable: options.reachable,
    effect: filterValue('effect', options.effect, [
      'read',
      'local_reversible_write',
      'bulk_write',
      'external_communication',
      'financial_commitment',
      'provider_administration',
      'irreversible_write',
    ]),
    kind: filterValue('kind', options.kind, ['query', 'mutation', 'job']),
    sandboxPolicy: filterValue('sandbox-policy', options.sandboxPolicy, ['allow', 'simulate', 'deny']),
    ...(query ? { query } : {}),
    ...(options.module !== undefined ? { module: options.module } : {}),
  };
  const tableColumns = ['id', 'effect', 'reachable', 'sandboxPolicy', 'summary'];
  return listPages(context, 'operations.discovery.list', input, { ...options, tableColumns }, 'moreflow find --help');
}

/** `moreflow modules`: the operations.modules.list page, verbatim. */
export async function runModules(
  context: CommandContext,
  positionals: readonly string[],
  options: ListPagingOptions
): Promise<ExitCode> {
  if (positionals.length > 0)
    throw new CliUsageError('moreflow modules takes no arguments.', 'moreflow modules --help');
  return listPages(context, 'operations.modules.list', {}, options, 'moreflow modules --help');
}

export type DescribeOptions = { example: boolean; full: boolean; related: boolean };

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
    ...(options.full ? { include: ['output_schema' as const, 'platform_errors' as const] } : {}),
  });
  if (options.example) {
    const example = body.discovery.examples[0];
    if (example) context.io.out(JSON.stringify(example.input));
    else
      context.io.err({
        type: 'notice',
        code: 'NO_EXAMPLE',
        message: `No example input is available for ${operationId}.`,
      });
    return exitCodes.ok;
  }
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}
