import { agentTrialCreateOutputSchema } from '@moreflow/operations-sandbox-entry/agent-trial';
import type { MetaMutationOutput, MetaOutput } from './meta-operations.js';

/**
 * Canonical response fixtures for the meta-operations the CLI interprets. Each is typed against the
 * `@moreflow/api` contract (so the CLI typecheck fails on drift) and parsed with the backend's public
 * output schema in contract-conformance.test.ts (so a refinement the type cannot express fails too).
 */

export const fixtureAccountId = '0b6f4a8e-5d2c-4f1a-9e3b-7c4d2a1f6e80';
export const fixtureUserId = '6d1e2f3a-4b5c-4d6e-8f70-81a2b3c4d5e6';
export const fixtureApprovalId = '3f1c7a92-4b58-4e2f-9a1d-7c8e2f4b6a10';

/** `operations.caller.get` for a static API token. */
export const apiTokenCaller = {
  id: 'tok_ci',
  kind: 'api_token',
  environment: 'live',
  account: { id: fixtureAccountId, name: 'Acme Coaching', mode: 'live' },
  grantedScopes: ['clients:read', 'clients:write'],
  apiToken: { label: 'CI', tokenPrefix: 'mfo_live_abc', readOnly: false, expiresAt: '2027-06-01T00:00:00.000Z' },
  oauthGrant: null,
  user: null
} satisfies MetaOutput<'operations.caller.get'>;

/** `operations.caller.get` for an OAuth grant, as a browser login verifies it. */
export const oauthGrantCaller = {
  id: 'oat_1',
  kind: 'oauth_grant',
  environment: 'live',
  account: { id: fixtureAccountId, name: 'Acme Coaching', mode: 'live' },
  grantedScopes: ['clients:read'],
  apiToken: null,
  oauthGrant: { client: { id: 'cli-client-1', name: 'Moreflow CLI' }, reach: 'account', connectionId: 'conn-1' },
  user: { id: fixtureUserId, name: 'Ada Coach' }
} satisfies MetaOutput<'operations.caller.get'>;

type ApprovalStatus = MetaOutput<'agent.approvals.get'>['status'];

/** `agent.approvals.get` in one status. */
export function approvalFixture(status: ApprovalStatus, operationId = 'clients.delete'): MetaOutput<'agent.approvals.get'> {
  return {
    id: fixtureApprovalId,
    operationId,
    status,
    createdAt: '2026-12-06T09:00:00.000Z',
    expiresAt: '2026-12-06T09:15:00.000Z',
    decidedAt: status === 'pending' ? null : '2026-12-06T09:01:00.000Z',
    consumed: false
  };
}

type OperationSummary = MetaOutput<'operations.discovery.list'>['items'][number];

/** One `operations.discovery.list` item. */
export function operationSummaryFixture(id: string, name = id): OperationSummary {
  const module = id.split('.')[0] ?? id;
  return {
    id,
    stability: 'stable',
    name,
    summary: `${name}.`,
    kind: 'query',
    effect: 'read',
    bundle: { id: `${module}:read`, module, access: 'read' },
    reachable: null,
    sandboxPolicy: null
  };
}

/** One `operations.discovery.list` page. */
export function findPageFixture(ids: readonly string[], nextCursor: string | null = null): MetaOutput<'operations.discovery.list'> {
  return { items: ids.map((id) => operationSummaryFixture(id)), nextCursor };
}

type ModuleSummary = MetaOutput<'operations.modules.list'>['items'][number];

export const clientsModule = { id: 'clients', purpose: 'CRM clients.', operationCount: 12, reachable: true } satisfies ModuleSummary;
export const dealsModule = { id: 'deals', purpose: 'Sales pipeline.', operationCount: 9, reachable: false } satisfies ModuleSummary;

/** One `operations.modules.list` page. */
export function modulesPageFixture(items: readonly ModuleSummary[], nextCursor: string | null = null): MetaOutput<'operations.modules.list'> {
  return { items: [...items], nextCursor };
}

/** A level 1 `operations.discovery.get` contract. */
export const describeContractFixture = {
  id: 'clients.create',
  stability: 'stable',
  name: 'Create client',
  summary: 'Creates a client.',
  kind: 'mutation',
  effect: 'local_reversible_write',
  bundle: { id: 'clients:write', module: 'clients', access: 'write' },
  audience: 'integration',
  contractVersion: 1,
  description: 'Creates one client in the account.',
  module: 'clients',
  auth: { mode: 'integration_token', scopes: [], publicScopes: ['clients:write'], requestAccountSource: null },
  requires: ['tenant.accountId'],
  sideEffects: ['creates a client'],
  discovery: { summary: 'Creates a client.', level: 1, examples: [{ name: 'Minimal', input: { firstName: 'Ada' }, output: { id: 'c1' } }] },
  invocation: {
    kind: 'operation',
    transport: 'hono',
    method: 'POST',
    path: '/operations/clients.create',
    operationId: 'clients.create',
    inputMode: 'json_body'
  },
  confirmation: 'policy',
  reversibility: 'reversible',
  constraints: { requires: ['tenant.accountId'], sideEffects: ['creates a client'], readiness: [] },
  idempotency: { required: true, scope: 'tenant', replay: 'same_result' },
  inputSchema: { type: 'object', properties: { firstName: { type: 'string' } } },
  outputSchema: null,
  errorSchema: null,
  errors: [
    {
      code: 'VALIDATION_ERROR',
      category: 'INVALID_ARGUMENT',
      when: 'The input is invalid.',
      recovery: { operation: 'operations.discovery.get', args: { id: 'clients.create' }, requiredFields: [] },
      nextAction: null
    }
  ],
  deprecated: null,
  agent: null,
  relatedOperations: [],
  nextOperations: [],
  sharedSchemas: null,
  callerPolicy: null,
  sandboxPolicy: null
} satisfies MetaOutput<'operations.discovery.get'>;

const trialApi = 'https://dev-api.moreflow.io';

/** `sandbox.agentTrial.create`: a fresh trial (parsed so the branded account id is the backend's own). */
export const agentTrialFixture: MetaMutationOutput<'sandbox.agentTrial.create'> = agentTrialCreateOutputSchema.parse({
  sandboxAccountId: fixtureAccountId,
  accountSlug: 'trial-abc',
  locale: 'de',
  kind: 'agent_trial',
  expiresAt: '2026-12-06T11:00:00.000Z',
  idleExpiresAt: '2026-12-06T10:00:00.000Z',
  apiToken: 'mfo_test_trialsecret123',
  tokenPrefix: 'mfo_test_tri',
  mcpUrl: `${trialApi}/mcp`,
  platformMcpUrl: `${trialApi}/platform/mcp`,
  apiBaseUrl: trialApi,
  upgrade: {
    platformMcpUrl: `${trialApi}/platform/mcp`,
    signupCheckoutTool: 'moreflow_start_signup_checkout',
    signupUrl: 'https://dev.moreflow.io/signup?button=agent_trial'
  },
  limits: { hardTtlSeconds: 7200, idleTtlSeconds: 3600, aiSpendMicroEuros: 0, mutationsLimit: 1600 }
});

/** `sandbox.agentTrial.delete`: a hard delete answers with an empty object. */
export const agentTrialDeleteFixture = {} satisfies MetaMutationOutput<'sandbox.agentTrial.delete'>;
