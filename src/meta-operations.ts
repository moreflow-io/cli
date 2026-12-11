import type { PublicApiContractMap } from '@moreflow/api';
import type { OperationCursorPage } from '@moreflow/api/transport';
import type { AgentTrialCreateInput, AgentTrialCreateOutput } from '@moreflow/operations-sandbox-entry/agent-trial';
import type { CommandContext } from './command-context.js';
import type { ApiCallResult } from './operations-api.js';

/**
 * The operations the CLI itself interprets. Their input and output types come, type-only, from
 * the `@moreflow/api` contract map, which `check:public-api-client` regenerates from the backend
 * registry, so an incompatible backend contract change fails the CLI typecheck.
 */
export type MetaOperationId =
  | 'operations.discovery.list'
  | 'operations.discovery.get'
  | 'operations.modules.list'
  | 'operations.caller.get'
  | 'agent.approvals.get';

export type MetaInput<Id extends MetaOperationId> = PublicApiContractMap[Id]['input'];
export type MetaOutput<Id extends MetaOperationId> = PublicApiContractMap[Id]['output'];

/** The meta-operations `find`, `modules` and `--all` page through. */
export type PagedMetaOperationId = 'operations.discovery.list' | 'operations.modules.list';

// Compile-time guard: `--all` reads { items, nextCursor } from every paged meta-operation.
const pagedContractsArePages: { [Id in PagedMetaOperationId]: MetaOutput<Id> extends OperationCursorPage ? true : never } = {
  'operations.discovery.list': true,
  'operations.modules.list': true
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
 * The writes `moreflow sandbox` sends. sandbox.agentTrial.create has no public API surface, so its
 * types come, type-only, from the backend schemas in `@moreflow/operations-sandbox-entry`; the
 * delete contract comes from the generated public contract map. Nothing of either is bundled.
 */
type MetaMutationContracts = {
  'sandbox.agentTrial.create': { input: AgentTrialCreateInput; output: AgentTrialCreateOutput };
  'sandbox.agentTrial.delete': Pick<PublicApiContractMap['sandbox.agentTrial.delete'], 'input' | 'output'>;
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
