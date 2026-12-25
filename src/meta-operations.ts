import type { OperationCursorPage } from '@moreflow/api/transport';
import type { AgentTrialCreateInput, AgentTrialCreateOutput } from '@moreflow/operations-sandbox-entry/agent-trial';
import type { CommandContext } from './command-context.js';
import type { CliMetaContracts } from './meta-contracts.generated.js';
import type { ApiCallResult } from './operations-api.js';

/** CLI reads are typed from the HTTP snapshots independently of SDK module selection. */
export type MetaOperationId = Exclude<keyof CliMetaContracts, MetaMutationId>;

export type MetaInput<Id extends MetaOperationId> = CliMetaContracts[Id]['input'];
export type MetaOutput<Id extends MetaOperationId> = CliMetaContracts[Id]['output'];

/** The meta-operations `find`, `modules` and `--all` page through. */
export type PagedMetaOperationId = 'operations.discovery.list' | 'operations.modules.list';

// Compile-time guard: `--all` reads { items, nextCursor } from every paged meta-operation.
const pagedContractsArePages: {
  [Id in PagedMetaOperationId]: MetaOutput<Id> extends OperationCursorPage ? true : never;
} = {
  'operations.discovery.list': true,
  'operations.modules.list': true,
};
void pagedContractsArePages;

/** Calls one meta-operation with input checked against its canonical contract. */
export async function callMetaOperation<Id extends MetaOperationId>(
  context: CommandContext,
  operationId: Id,
  input: MetaInput<Id>
): Promise<ApiCallResult & { body: MetaOutput<Id> }> {
  // Every meta-operation is a read, so it is sent without an idempotency key.
  const result = await context.call(operationId, input, { readOnly: true });
  // External payload: the server validated the response against this contract before sending it.
  return { ...result, body: result.body as MetaOutput<Id> };
}

/**
 * Storage and sandbox writes. sandbox.agentTrial.create has no public API surface, so its
 * types come, type-only, from the backend schemas in `@moreflow/operations-sandbox-entry`; the
 * delete contract comes from the generated public contract map. Nothing of either is bundled.
 */
type MetaMutationContracts = Pick<CliMetaContracts, Extract<keyof CliMetaContracts, `storage.${string}`>> & {
  'sandbox.agentTrial.create': { input: AgentTrialCreateInput; output: AgentTrialCreateOutput };
  'sandbox.agentTrial.delete': CliMetaContracts['sandbox.agentTrial.delete'];
};

export type MetaMutationId = keyof MetaMutationContracts;
export type MetaMutationInput<Id extends MetaMutationId> = MetaMutationContracts[Id]['input'];
export type MetaMutationOutput<Id extends MetaMutationId> = MetaMutationContracts[Id]['output'];

/** Calls one CLI-interpreted write with input checked against its canonical contract. */
export async function callMetaMutation<Id extends MetaMutationId>(
  context: CommandContext,
  operationId: Id,
  input: MetaMutationInput<Id>,
  options: { idempotencyKey?: string } = {}
): Promise<ApiCallResult & { body: MetaMutationOutput<Id> }> {
  const result = await context.call(operationId, input, options);
  // External payload: the server validated the response against this contract before sending it.
  return { ...result, body: result.body as MetaMutationOutput<Id> };
}
