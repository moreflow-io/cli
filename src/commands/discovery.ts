import type { CommandContext } from '../command-context.js';
import { type ExitCode, exitCodes } from '../io.js';
import { CliUsageError } from '../usage-error.js';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Keeps the named keys that are present, in the given order. */
function pick(source: JsonRecord, keys: readonly string[]): JsonRecord {
  return Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
}

export type FindOptions = { module: string | undefined; limit: number | undefined };

/** `moreflow find [query]`: ranked search over the operations this credential can see. */
export async function runFind(
  context: CommandContext,
  positionals: readonly string[],
  options: FindOptions
): Promise<ExitCode> {
  const query = positionals.join(' ').trim();
  const { body } = await context.call('operations.discovery.list', {
    ...(query ? { query } : {}),
    ...(options.module !== undefined ? { module: options.module } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {})
  });
  context.io.out(JSON.stringify(body ?? null));
  return exitCodes.ok;
}

/** `moreflow modules`: the module ids, the first level of discovery. */
export async function runModules(context: CommandContext, positionals: readonly string[]): Promise<ExitCode> {
  if (positionals.length > 0) throw new CliUsageError('moreflow modules takes no arguments.', 'moreflow modules --help');
  const ids: unknown[] = [];
  let cursor: string | undefined;
  do {
    const { body } = await context.call('operations.modules.list', { limit: 100, ...(cursor ? { cursor } : {}) });
    const page = recordOf(body);
    for (const item of listOf(page.items)) ids.push(recordOf(item).id);
    cursor = typeof page.nextCursor === 'string' ? page.nextCursor : undefined;
  } while (cursor);
  context.io.out(JSON.stringify({ modules: ids }));
  return exitCodes.ok;
}

/**
 * What a caller needs to call the operation correctly, without the output
 * schema and the presentation metadata that `--full` adds.
 */
function compactContract(contract: JsonRecord): JsonRecord {
  const agent = recordOf(contract.agent);
  const examples = listOf(recordOf(contract.discovery).examples).map((example) =>
    pick(recordOf(example), ['name', 'input'])
  );
  return {
    ...pick(contract, ['id', 'name', 'summary', 'description', 'kind', 'stability', 'deprecated']),
    ...pick(agent, ['effect', 'confirmation', 'reversibility']),
    idempotencyKeyRequired: recordOf(contract.idempotency).required === true,
    ...pick(contract, ['bundle', 'requires', 'sideEffects', 'callerPolicy']),
    input: contract.inputSchema,
    ...(examples.length > 0 ? { examples } : {}),
    errors: listOf(contract.errors).map((error) => pick(recordOf(error), ['code', 'when', 'recovery'])),
    ...pick(contract, ['relatedOperations', 'nextOperations'])
  };
}

export type DescribeOptions = { full: boolean; related: boolean };

/** `moreflow describe <operationId>`: the live contract of one operation. */
export async function runDescribe(
  context: CommandContext,
  positionals: readonly string[],
  options: DescribeOptions
): Promise<ExitCode> {
  const [operationId, ...extra] = positionals;
  if (!operationId || extra.length > 0) {
    throw new CliUsageError('Name one operation: moreflow describe <operationId>.', 'moreflow describe --help');
  }
  const { body } = await context.call('operations.discovery.get', {
    id: operationId,
    ...(options.related ? { level: 2 } : {})
  });
  context.io.out(JSON.stringify(options.full || !isRecord(body) ? (body ?? null) : compactContract(body)));
  return exitCodes.ok;
}
