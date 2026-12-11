// @vitest-environment node
import { projectPublicOutputSchema, projectPublicOutputValue } from '@moreflow/operations-core/public-output-projection';
import { createPublicAgentApprovalGetOperation } from '@moreflow/operations-platform/api/agent-approvals-get';
import { createOperationCallerOperations } from '@moreflow/operations-platform/caller-operation';
import { createOperationDiscoveryOperations } from '@moreflow/operations-platform/discovery';
import { createSandboxAgentTrialOperations, type SandboxAgentTrialPorts } from '@moreflow/operations-sandbox-entry/agent-trial';
import { describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import type { CliIo } from './io.js';
import {
  agentTrialDeleteFixture,
  agentTrialFixture,
  apiTokenCaller,
  approvalFixture,
  clientsModule,
  dealsModule,
  describeContractFixture,
  findPageFixture,
  fixtureApprovalId,
  modulesPageFixture,
  oauthGrantCaller
} from './meta-operation-fixtures.test-support.js';
import type { MetaMutationId, MetaOperationId } from './meta-operations.js';

/**
 * Runs the CLI against the backend's real meta-operation specs: discovery executes over a real
 * catalog, every request is parsed with the canonical input schema, and every response is projected
 * and parsed exactly as the public API serves it, so a CLI input or a fixture the backend would
 * refuse fails here in milliseconds.
 */

type Spec = ReturnType<typeof createOperationDiscoveryOperations>[number];
type RuntimeContext = Parameters<Spec['execute']>[0];

const unused = () => {
  throw new Error('The conformance test never executes operations.caller.get.');
};
const catalog: Spec[] = [];
catalog.push(
  ...createOperationDiscoveryOperations(() => catalog),
  ...createOperationCallerOperations({ tokens: { get: unused }, accounts: { getAccount: unused, getCompany: unused, getUser: unused }, oauthClientName: unused }),
  createPublicAgentApprovalGetOperation({ repository: { get: unused } as never })
);

// The sandbox trial writes `moreflow sandbox` sends; kept out of the discovery catalog above so the
// discovery assertions stay about the meta-operations. Their ports are never reached: no test executes them.
const sandboxTrialOperations: Spec[] = createSandboxAgentTrialOperations(
  new Proxy({} as SandboxAgentTrialPorts, {
    get: () => unused
  })
);

function spec(id: MetaOperationId | MetaMutationId): Spec {
  const found = [...catalog, ...sandboxTrialOperations].find((operation) => operation.id === id);
  if (!found) throw new Error(`${id} is missing from the backend catalog.`);
  return found;
}

const runtimeContext = (): RuntimeContext => ({
  auth: { mode: 'anonymous', scopes: [] },
  tenant: {},
  request: { requestId: 'req_conformance', traceId: 'trace_conformance' }
});

/** What the public HTTP boundary sends: the projected output, every key present. */
function wire(operation: Spec, output: unknown): unknown {
  const value = projectPublicOutputValue(operation.outputSchema, operation.outputSchema.parse(output), operation.auth);
  return projectPublicOutputSchema(operation.outputSchema, operation.auth).parse(value);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

type Backend = { approvals?: string[]; caller?: unknown; trialStatus?: number };

/** The API behind the CLI's fetch: real discovery, schema-checked caller and approval answers, one gated write. */
function backend(options: Backend = {}) {
  const requests: Array<{ operationId: string; body: Record<string, unknown> }> = [];
  const headers: Array<{ authorization: string | null; idempotencyKey: string | null }> = [];
  const files = new Map<string, string>();
  let polls = 0;
  const respond = async (operationId: string, body: Record<string, unknown>, approvalToken: string | null) => {
    if (operationId === 'clients.delete') {
      if (approvalToken === 'tok-1') return json({ deleted: true });
      const details = { approvalId: fixtureApprovalId, approvalToken: 'tok-1', reviewUrl: `https://app.moreflow.io/approvals/${fixtureApprovalId}` };
      return json({ error: { code: 'CONFIRMATION_REQUIRED', category: 'FAILED_PRECONDITION', message: 'Approval required.', details } }, 409);
    }
    const operation = spec(operationId as MetaOperationId | MetaMutationId);
    const input = operation.inputSchema.parse(body);
    if (operationId === 'sandbox.agentTrial.create') return json(wire(operation, agentTrialFixture));
    if (operationId === 'sandbox.agentTrial.delete') {
      if (options.trialStatus === 404) {
        return json({ error: { code: 'NOT_FOUND', category: 'NOT_FOUND', message: 'No active anonymous sandbox trial exists for this account.' } }, 404);
      }
      return json(wire(operation, agentTrialDeleteFixture));
    }
    if (operationId === 'operations.caller.get') return json(wire(operation, options.caller ?? apiTokenCaller));
    if (operationId === 'agent.approvals.get') {
      const statuses = options.approvals ?? ['approved'];
      const status = statuses[Math.min(polls++, statuses.length - 1)] as 'pending';
      return json(wire(operation, approvalFixture(status)));
    }
    return json(wire(operation, await operation.execute(runtimeContext(), input)));
  };
  let clock = Date.parse('2026-12-06T09:00:00.000Z');
  const out: string[] = [];
  const io: CliIo = {
    env: { MOREFLOW_API_TOKEN: 'fixture-token', MOREFLOW_API_BASE_URL: 'http://localhost:4010' },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const operationId = new URL(request.url).pathname.replace('/operations/', '');
      const body = JSON.parse(await request.text()) as Record<string, unknown>;
      requests.push({ operationId, body });
      headers.push({ authorization: request.headers.get('authorization'), idempotencyKey: request.headers.get('idempotency-key') });
      return respond(operationId, body, request.headers.get('x-moreflow-agent-approval'));
    },
    out: (line) => out.push(line),
    err: () => undefined,
    readStdin: async () => 'mfo_live_abcdefghij\n',
    readFile: async (path) => {
      const stored = files.get(path);
      if (stored === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      return stored;
    },
    writePrivateFile: async (path, content) => {
      files.set(path, content);
    },
    withFileLock: (_path, action) => action(),
    openBrowser: async () => undefined,
    listenForCallback: async () => {
      throw new Error('The conformance test never logs in with a browser.');
    },
    homeDir: '/home/tester',
    platform: 'linux',
    stdinIsTerminal: false,
    promptSecret: async () => '',
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    }
  };
  return {
    io,
    out,
    requests,
    headers,
    run: (...argv: string[]) => runCli(argv, io, '1.2.3'),
    lines: () => out.map((line) => JSON.parse(line) as Record<string, unknown>)
  };
}

describe('CLI fixtures are exactly what the public API serves', () => {
  it.each([
    ['operations.caller.get', apiTokenCaller],
    ['operations.caller.get', oauthGrantCaller],
    ...(['pending', 'approved', 'rejected', 'expired'] as const).map((status) => ['agent.approvals.get', approvalFixture(status)] as const),
    ['operations.discovery.list', findPageFixture(['clients.create', 'clients.list'], 'next')],
    ['operations.modules.list', modulesPageFixture([clientsModule, dealsModule])],
    ['operations.discovery.get', describeContractFixture],
    ['sandbox.agentTrial.create', agentTrialFixture],
    ['sandbox.agentTrial.delete', agentTrialDeleteFixture]
  ] as const)('%s', (operationId, fixture) => {
    const operation = spec(operationId);
    expect(projectPublicOutputSchema(operation.outputSchema, operation.auth).parse(fixture)).toEqual(fixture);
  });
});

describe('discovery commands against the real discovery operations', () => {
  it('modules and modules --all', async () => {
    const cli = backend();
    expect(await cli.run('modules')).toBe(0);
    expect(cli.lines()[0]).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id: 'operations', operationCount: 5 })]) });
    expect(await cli.run('modules', '--all', '--limit', '1')).toBe(0);
    expect(cli.lines().slice(1).map(({ id }) => id)).toEqual(['agent', 'operations']);
    expect(cli.requests.map(({ body }) => body)).toEqual([{}, { limit: 1 }, { limit: 1, cursor: expect.any(String) }]);
  });

  it('find, and find --all from a --cursor', async () => {
    const cli = backend();
    expect(await cli.run('find', 'approval', '--module', 'agent', '--limit', '5')).toBe(0);
    expect(cli.lines()[0]).toMatchObject({ items: [{ id: 'agent.approvals.get' }], nextCursor: null });
    expect(await cli.run('find', '--limit', '1')).toBe(0);
    const cursor = cli.lines()[1]?.nextCursor as string;
    expect(await cli.run('find', '--all', '--cursor', cursor, '--limit', '2')).toBe(0);
    const streamed = cli.lines().slice(2).map(({ id }) => id);
    expect(streamed).toHaveLength(catalog.length - 1);
    expect(streamed).not.toContain('agent.approvals.get');
  });

  it('describe, describe --related and describe --full', async () => {
    const cli = backend();
    expect(await cli.run('describe', 'agent.approvals.get')).toBe(0);
    expect(await cli.run('describe', 'operations.discovery.list', '--related')).toBe(0);
    expect(await cli.run('describe', 'operations.discovery.get', '--full')).toBe(0);
    const [level1, related, full] = cli.lines();
    expect(level1).toMatchObject({ id: 'agent.approvals.get', outputSchema: null, confirmation: 'never', errors: [{ code: 'NOT_FOUND' }] });
    expect(related).toHaveProperty('relatedOperations');
    expect(related).toHaveProperty('nextOperations');
    expect(full).toMatchObject({ outputSchema: { type: 'object' }, errorSchema: { $ref: '#/sharedSchemas/operationFailure' } });
    expect(full?.sharedSchemas).toHaveProperty('operationFailure');
    expect(cli.requests.map(({ body }) => body)).toEqual([
      { id: 'agent.approvals.get' },
      { id: 'operations.discovery.list', level: 2 },
      { id: 'operations.discovery.get', level: 2, include: ['output_schema', 'platform_errors'] }
    ]);
  });
});

describe('caller commands against the caller schema', () => {
  it('whoami', async () => {
    const cli = backend({ caller: oauthGrantCaller });
    expect(await cli.run('whoami')).toBe(0);
    expect(cli.lines()[0]).toMatchObject({ caller: oauthGrantCaller });
  });

  it('auth login --with-token', async () => {
    const cli = backend();
    Object.assign(cli.io.env, { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' });
    expect(await cli.run('auth', 'login', '--with-token')).toBe(0);
    expect(cli.lines()[0]).toMatchObject({ profile: 'default', caller: apiTokenCaller });
    expect(cli.requests).toEqual([{ operationId: 'operations.caller.get', body: {} }]);
  });
});

describe('call --wait-for-approval against the approval schema', () => {
  it.each([
    [['pending', 'approved'], 0],
    [['rejected'], 4],
    [['expired'], 7],
    [['pending'], 7]
  ] as const)('%j exits %i', async (approvals, exitCode) => {
    const cli = backend({ approvals: [...approvals] });
    const argv = ['call', 'clients.delete', '{"id":"c1"}', '--wait-for-approval', '--approval-timeout', '30'];
    expect(await cli.run(...argv)).toBe(exitCode);
    const polls = cli.requests.filter(({ operationId }) => operationId === 'agent.approvals.get');
    expect(polls.length).toBeGreaterThan(0);
    for (const { body } of polls) expect(body).toEqual({ approvalId: fixtureApprovalId });
    if (exitCode === 0) expect(cli.out).toEqual(['{"deleted":true}']);
  });
});

describe('sandbox commands against the agent trial schemas', () => {
  const trialEnv = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: 'http://localhost:4010' };

  it('sandbox start, status and end', async () => {
    const cli = backend();
    Object.assign(cli.io.env, trialEnv);
    expect(await cli.run('sandbox', 'start', '--locale', 'de')).toBe(0);
    expect(await cli.run('sandbox', 'status')).toBe(0);
    expect(await cli.run('sandbox', 'end')).toBe(0);
    const [started, status, ended] = cli.lines();
    const sandbox = {
      kind: 'agent_trial',
      sandboxAccountId: agentTrialFixture.sandboxAccountId,
      accountSlug: agentTrialFixture.accountSlug,
      locale: agentTrialFixture.locale,
      expiresAt: agentTrialFixture.expiresAt,
      idleExpiresAt: agentTrialFixture.idleExpiresAt,
      mcpUrl: agentTrialFixture.mcpUrl,
      platformMcpUrl: agentTrialFixture.upgrade.platformMcpUrl,
      signupUrl: agentTrialFixture.upgrade.signupUrl
    };
    expect(started).toMatchObject({ profile: 'sandbox', activeProfile: 'sandbox', tokenPrefix: agentTrialFixture.tokenPrefix, sandbox: { ...sandbox, mode: 'sandbox', expired: false } });
    expect(status).toMatchObject({ profile: 'sandbox', active: true, sandbox: { ...sandbox, expired: false } });
    expect(ended).toEqual({ removedProfile: 'sandbox', sandboxAccountId: agentTrialFixture.sandboxAccountId, ended: true, alreadyEnded: false, activeProfile: null });
    expect(cli.out.join('\n')).not.toContain(agentTrialFixture.apiToken);
    expect(cli.requests).toEqual([
      { operationId: 'sandbox.agentTrial.create', body: { locale: 'de' } },
      { operationId: 'sandbox.agentTrial.delete', body: { confirm: true } }
    ]);
    expect(cli.headers).toEqual([
      { authorization: null, idempotencyKey: expect.any(String) },
      { authorization: `Bearer ${agentTrialFixture.apiToken}`, idempotencyKey: expect.any(String) }
    ]);
  });

  it('sandbox end forgets a trial the server no longer knows', async () => {
    const cli = backend({ trialStatus: 404 });
    Object.assign(cli.io.env, trialEnv);
    expect(await cli.run('sandbox', 'start')).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ locale: 'en' });
    expect(await cli.run('sandbox', 'end')).toBe(0);
    expect(cli.lines()[1]).toMatchObject({ removedProfile: 'sandbox', alreadyEnded: true });
  });
});
