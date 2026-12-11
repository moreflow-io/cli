// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { type Browser, harness, harnessStart, json, type Responder } from './cli-harness.test-support';
import {
  apiTokenCaller,
  approvalFixture,
  clientsModule,
  dealsModule,
  describeContractFixture,
  findPageFixture,
  fixtureApprovalId,
  modulesPageFixture,
  oauthGrantCaller
} from './meta-operation-fixtures.test-support';
import { OperationsApi } from './operations-api';
import { PromptCancelledError } from './secret-prompt';
import { exitCodes } from './io';

describe('moreflow call', () => {
  it('posts the JSON input to the operation and prints the bare response', async () => {
    const cli = harness(() => json({ items: [{ id: 'c1' }], nextCursor: null }));

    expect(await cli.run('call', 'clients.list', '{"limit":5}')).toBe(0);

    expect(cli.out).toEqual(['{"items":[{"id":"c1"}],"nextCursor":null}']);
    expect(cli.err).toEqual([]);
    const [{ request, body }] = cli.requests as [{ request: Request; body: unknown }];
    expect(request.url).toBe('http://localhost:4010/operations/clients.list');
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer fixture-token');
    expect(request.headers.get('user-agent')).toBe('moreflow-cli/1.2.3');
    expect(request.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/u);
    expect(body).toEqual({ limit: 5 });
  });

  it('calls an operation id it has never heard of: the server is the catalog', async () => {
    const cli = harness(() => json({ ok: true }));
    expect(await cli.run('call', 'brandNew.things.create', '{"name":"x"}')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('http://localhost:4010/operations/brandNew.things.create');
  });

  it('reads the input from a file and from stdin, and sends {} without one', async () => {
    const cli = harness(() => json({}), { stdin: '{"from":"stdin"}', files: { 'input.json': '{"from":"file"}' } });

    await cli.run('call', 'x.y', '@input.json');
    await cli.run('call', 'x.y', '-');
    await cli.run('call', 'x.y');

    expect(cli.requests.map(({ body }) => body)).toEqual([{ from: 'file' }, { from: 'stdin' }, {}]);
  });

  it('keeps string values that look like numbers exactly as written', async () => {
    const cli = harness(() => json({}));
    await cli.run('call', 'clients.update', '{"postalCode":"01234","limit":5}');
    expect(cli.requests[0]?.body).toEqual({ postalCode: '01234', limit: 5 });
  });

  it.each([
    ['not json', '{limit:5}', 'not valid JSON'],
    ['an array', '[1]', 'must be a JSON object'],
    ['a missing file', '@missing.json', 'Cannot read the input file']
  ])('refuses %s before any request', async (_name, input, message) => {
    const cli = harness(() => json({}));
    expect(await cli.run('call', 'x.y', input)).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.errorLine()).toMatchObject({ type: 'error', error: { code: 'CLI_USAGE', category: 'INVALID_ARGUMENT' }, next: 'moreflow call --help' });
    expect(cli.errorLine().error.message).toContain(message);
  });

  it('sends the caller-supplied idempotency key and approval token', async () => {
    const cli = harness(() => json({}));
    await cli.run('call', 'x.create', '{}', '--idempotency-key', 'key-1', '--approval-token', 'approval-1');
    const headers = cli.requests[0]?.request.headers;
    expect(headers?.get('idempotency-key')).toBe('key-1');
    expect(headers?.get('x-moreflow-agent-approval')).toBe('approval-1');
  });

  it('adds confirm only through --confirm, never from the input', async () => {
    const cli = harness(() => json({}));

    expect(await cli.run('call', 'x.delete', '{"id":"1"}', '--confirm')).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ id: '1', confirm: true });

    expect(await cli.run('call', 'x.delete', '{"id":"1","confirm":true}')).toBe(2);
    expect(cli.requests).toHaveLength(1);
    expect(cli.errorLine().error.message).toContain('Pass --confirm');
  });

  it('follows nextCursor with --all and prints one item per line', async () => {
    const cli = harness((_request, body) => {
      const cursor = (body as { cursor?: string }).cursor;
      if (cursor === undefined) return json({ items: [{ n: 1 }, { n: 2 }], nextCursor: 'p2' });
      if (cursor === 'p2') return json({ items: [{ n: 3 }], nextCursor: 'p3' });
      return json({ items: [{ n: 4 }], nextCursor: null });
    });

    expect(await cli.run('call', 'clients.list', '{"status":"lead"}', '--all')).toBe(0);

    expect(cli.out).toEqual(['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}']);
    expect(cli.requests.map(({ body }) => body)).toEqual([
      { status: 'lead' },
      { status: 'lead', cursor: 'p2' },
      { status: 'lead', cursor: 'p3' }
    ]);
  });

  it('sends the page requests of --all as reads, without an idempotency key', async () => {
    const cli = harness((_request, body) =>
      json({ items: [{ n: 1 }], nextCursor: (body as { cursor?: string }).cursor ? null : 'p2' })
    );
    await cli.run('call', 'clients.list', '--all');
    const keys = cli.requests.map(({ request }) => request.headers.get('idempotency-key'));
    expect(keys).toEqual([null, null]);
  });

  it('stops --all at --max-items without fetching further pages', async () => {
    const cli = harness(() => json({ items: [{ n: 1 }, { n: 2 }], nextCursor: 'more' }));
    expect(await cli.run('call', 'clients.list', '--all', '--max-items', '3')).toBe(0);
    expect(cli.out).toEqual(['{"n":1}', '{"n":2}', '{"n":1}']);
    expect(cli.requests).toHaveLength(2);
  });

  it('fails --all on a repeating cursor instead of looping forever', async () => {
    const cli = harness(() => json({ items: [{ n: 1 }], nextCursor: 'same' }));
    expect(await cli.run('call', 'clients.list', '--all')).toBe(1);
    expect(cli.out).toEqual(['{"n":1}', '{"n":1}']);
    expect(cli.requests).toHaveLength(2);
    expect(cli.errorLine().error).toMatchObject({
      code: 'INVALID_RESPONSE',
      message: 'The clients.list cursor repeated; refusing to loop forever.'
    });
  });

  it('refuses --all for an operation that does not return pages', async () => {
    const cli = harness(() => json({ id: 'c1' }));
    expect(await cli.run('call', 'clients.get', '{"id":"c1"}', '--all')).toBe(2);
    expect(cli.errorLine().error.message).toContain('does not return pages');
  });

  it('announces a deprecated operation on stderr and still prints the result', async () => {
    const cli = harness(() => json({ ok: true }, 200, { Deprecation: '@1767225600', Sunset: 'Thu, 01 Jan 2027 00:00:00 GMT' }));
    expect(await cli.run('call', 'old.thing.get')).toBe(0);
    expect(cli.out).toEqual(['{"ok":true}']);
    expect(cli.errorLine()).toEqual({
      type: 'notice',
      code: 'OPERATION_DEPRECATED',
      message: 'old.thing.get is deprecated and stops working on Thu, 01 Jan 2027 00:00:00 GMT.',
      next: 'moreflow describe old.thing.get'
    });
  });

  it('repeats the explicit target flags in the deprecation next command', async () => {
    const cli = harness(() => json({ ok: true }, 200, { Deprecation: '@1767225600' }));
    expect(
      await cli.run('call', 'old.thing.get', '--account', '0b7d9c3e-8b0f-4ec0-94c5-7f6e8d9c0b1a', '--base-url', 'http://localhost:4010')
    ).toBe(0);
    expect(cli.errorLine()).toMatchObject({
      type: 'notice',
      next: "moreflow describe old.thing.get --account '0b7d9c3e-8b0f-4ec0-94c5-7f6e8d9c0b1a' --base-url 'http://localhost:4010'"
    });
  });

  it('prints no deprecation notice for a current operation', async () => {
    const cli = harness(() => json({ ok: true }, 200, { 'X-Request-Id': 'req-1' }));
    expect(await cli.run('call', 'current.thing.get')).toBe(0);
    expect(cli.err).toEqual([]);
  });

  it('keeps the response metadata of concurrent calls apart', async () => {
    let releaseSlow: () => void = () => undefined;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    const cli = harness(async (request) => {
      if (request.url.endsWith('/slow.get')) {
        await slowGate;
        return json({ slow: true }, 200, { 'X-Request-Id': 'req-slow', Deprecation: '@1767225600' });
      }
      return json({ fast: true }, 200, { 'X-Request-Id': 'req-fast' });
    });
    const api = new OperationsApi(
      cli.io,
      { baseUrl: 'http://localhost:4010', token: 'fixture-token', profile: undefined, tokenSource: 'environment' },
      { cliVersion: '1.2.3' }
    );

    const slow = api.call('slow.get', {});
    const fast = await api.call('fast.get', {});
    releaseSlow();

    expect(fast).toMatchObject({ body: { fast: true }, metadata: { requestId: 'req-fast', deprecation: undefined } });
    expect(await slow).toMatchObject({ body: { slow: true }, metadata: { requestId: 'req-slow', deprecation: '@1767225600' } });
  });
});

describe('failures', () => {
  const apiError = (error: Record<string, unknown>, status: number) => () => json({ error }, status);

  it('sends X-Moreflow-Account-Id from --account, falling back to MOREFLOW_ACCOUNT_ID', async () => {
    const account = '7d6f1c1e-3b0a-4d8e-9a51-2f4c8b1e6a90';
    const fromFlag = harness(() => json({}), { env: { MOREFLOW_ACCOUNT_ID: 'from-env' } });
    await fromFlag.run('call', 'clients.list', '--account', account);
    expect(fromFlag.requests[0]?.request.headers.get('x-moreflow-account-id')).toBe(account);
    const fromEnv = harness(() => json({}), { env: { MOREFLOW_ACCOUNT_ID: account } });
    await fromEnv.run('modules');
    expect(fromEnv.requests[0]?.request.headers.get('x-moreflow-account-id')).toBe(account);
    const none = harness(() => json({}));
    await none.run('call', 'clients.list');
    expect(none.requests[0]?.request.headers.has('x-moreflow-account-id')).toBe(false);
  });

  it('turns error.nextAction into the hint when no recovery operation exists', async () => {
    const error = {
      code: 'FORBIDDEN',
      category: 'PERMISSION_DENIED',
      message: 'Integration token does not include the requested operation scope.',
      recovery: null,
      nextAction: { kind: 'reauthorize', instruction: 'Reissue the token with clients:write.', requiredScopes: ['clients:write'] }
    };
    const cli = harness(apiError(error, 403));
    expect(await cli.run('call', 'clients.create', '{}')).toBe(4);
    expect(cli.errorLine()).toMatchObject({ error, hint: 'Reissue the token with clients:write.' });
    expect(cli.errorLine().next).toBeUndefined();
  });

  it('prints the API error unchanged with the command its recovery names', async () => {
    const error = {
      code: 'CLIENT_NO_EMAIL',
      category: 'FAILED_PRECONDITION',
      message: 'Client has no email address.',
      recovery: { operation: 'clients.update', args: { id: 'c1', note: "it's" } }
    };
    const cli = harness(apiError(error, 422));

    expect(await cli.run('call', 'invoices.send', '{"id":"i1"}', '--idempotency-key', 'k1')).toBe(7);

    expect(cli.out).toEqual([]);
    expect(cli.errorLine()).toEqual({
      type: 'error',
      error,
      operationId: 'invoices.send',
      status: 422,
      idempotencyKey: 'k1',
      next: `moreflow call clients.update '{"id":"c1","note":"it'\\''s"}'`
    });
  });

  it('points a recovery to discovery at moreflow describe', async () => {
    const cli = harness(
      apiError({ code: 'VALIDATION_ERROR', category: 'INVALID_ARGUMENT', message: 'Invalid input.', recovery: { operation: 'operations.discovery.get', args: { id: 'clients.create' } } }, 400)
    );
    expect(await cli.run('call', 'clients.create', '{}')).toBe(6);
    expect(cli.errorLine().next).toBe('moreflow describe clients.create');
  });

  it.each([
    ['UNAUTHENTICATED', 401, 3],
    ['PERMISSION_DENIED', 403, 4],
    ['NOT_FOUND', 404, 5],
    ['INVALID_ARGUMENT', 400, 6],
    ['FAILED_PRECONDITION', 412, 7],
    ['ALREADY_EXISTS', 409, 8],
    ['ABORTED', 409, 8],
    ['RESOURCE_EXHAUSTED', 402, 9],
    ['INTERNAL', 400, 1]
  ])('exits with the code of category %s', async (category, status, exitCode) => {
    const cli = harness(apiError({ code: 'SOME_CODE', category, message: 'x' }, status));
    expect(await cli.run('call', 'x.y', '--max-retries', '0')).toBe(exitCode);
  });

  it('reports every failure as one type:error line whose error carries a valid category', async () => {
    const cli = harness(apiError({ code: 'NOT_FOUND', category: 'NOT_FOUND', message: 'No such client.' }, 404));
    expect(await cli.run('call', 'clients.get', '{"id":"c1"}')).toBe(5);
    expect(cli.err).toHaveLength(1);
    expect(cli.errorLine()).toMatchObject({ type: 'error', operationId: 'clients.get', error: { code: 'NOT_FOUND', category: 'NOT_FOUND' } });
  });

  it('gives a usage error the INVALID_ARGUMENT category and exit code 2', async () => {
    const cli = harness(() => json({}));
    expect(await cli.run('call')).toBe(2);
    expect(cli.errorLine()).toEqual({
      type: 'error',
      error: { code: 'CLI_USAGE', category: 'INVALID_ARGUMENT', message: expect.any(String) },
      next: 'moreflow call --help'
    });
  });

  it('gives an unexpected failure the INTERNAL category and exit code 1', async () => {
    const cli = harness(() => json({}), { typedSecret: '' });
    cli.io.promptSecret = async () => {
      throw new Error('Boom.');
    };
    expect(await cli.run('auth', 'login', '--with-token')).toBe(1);
    expect(cli.errorLine()).toEqual({ type: 'error', error: { code: 'CLI_INTERNAL', category: 'INTERNAL', message: 'Boom.' } });
  });

  it('reports a cancelled secret prompt as CLI_CANCELLED with the ABORTED category exit code', async () => {
    const cli = harness(() => json({}), { typedSecret: '' });
    cli.io.promptSecret = async () => {
      throw new PromptCancelledError();
    };
    expect(await cli.run('auth', 'login', '--with-token')).toBe(exitCodes.conflict);
    expect(cli.errorLine()).toEqual({
      type: 'error',
      error: { code: 'CLI_CANCELLED', category: 'ABORTED', message: 'The prompt was cancelled; nothing was sent.' }
    });
    expect(cli.requests).toHaveLength(0);
  });

  it('never turns a confirmation refusal into a ready-to-run command', async () => {
    const cli = harness(
      apiError({ code: 'CONFIRMATION_REQUIRED', category: 'FAILED_PRECONDITION', message: 'Confirm first.', recovery: { operation: 'clients.delete', args: { id: 'c1', confirm: true } } }, 409)
    );

    expect(await cli.run('call', 'clients.delete', '{"id":"c1"}', '--idempotency-key', 'k1')).toBe(7);

    const report = cli.errorLine();
    expect(report.next).toBeUndefined();
    expect(report.hint).toContain('only after they approve');
    expect(report.hint).toContain(`moreflow call clients.delete '{"id":"c1"}' --idempotency-key k1 --confirm`);
  });

  it('names the approval page and the approved retry for an agent approval', async () => {
    const cli = harness(
      apiError(
        {
          code: 'CONFIRMATION_REQUIRED',
          category: 'FAILED_PRECONDITION',
          message: 'Approval required.',
          details: { approvalId: 'a1', approvalToken: 'tok-1', reviewUrl: 'https://app.moreflow.io/approvals/a1' }
        },
        409
      )
    );

    await cli.run('call', 'clients.delete', '{"id":"c1"}', '--idempotency-key', 'k1');

    expect(cli.errorLine().hint).toContain('https://app.moreflow.io/approvals/a1');
    expect(cli.errorLine().hint).toContain('--idempotency-key k1 --approval-token tok-1');
  });

  describe('--wait-for-approval', () => {
    const approvalId = fixtureApprovalId;
    const refusal = json(
      {
        error: {
          code: 'CONFIRMATION_REQUIRED',
          category: 'FAILED_PRECONDITION',
          message: 'Approval required.',
          details: { approvalId, approvalToken: 'tok-1', reviewUrl: `https://app.moreflow.io/approvals/${approvalId}` }
        }
      },
      409
    );
    const approvalStatus = (status: 'pending' | 'approved' | 'rejected' | 'expired') => json(approvalFixture(status));
    function scripted(statuses: Array<'pending' | 'approved' | 'rejected' | 'expired'>) {
      let polls = 0;
      return harness((request) => {
        if (request.url.endsWith('/operations/agent.approvals.get')) return approvalStatus(statuses[Math.min(polls++, statuses.length - 1)] ?? 'pending');
        return request.headers.get('x-moreflow-agent-approval') === 'tok-1' ? json({ deleted: true }) : refusal.clone();
      });
    }
    const operationCalls = (cli: ReturnType<typeof harness>) =>
      cli.requests.filter(({ request }) => request.url.endsWith('/operations/clients.delete'));

    it('waits for the approval and runs the approved retry once with the same key', async () => {
      const cli = scripted(['pending', 'approved']);

      expect(await cli.run('call', 'clients.delete', '{"id":"c1"}', '--wait-for-approval', '--idempotency-key', 'k1')).toBe(0);

      expect(cli.out).toEqual(['{"deleted":true}']);
      const writes = operationCalls(cli);
      expect(writes).toHaveLength(2);
      expect(writes.map(({ request }) => request.headers.get('idempotency-key'))).toEqual(['k1', 'k1']);
      expect(writes[1]?.request.headers.get('x-moreflow-agent-approval')).toBe('tok-1');
      expect(cli.requests.filter(({ request }) => request.url.endsWith('/operations/agent.approvals.get')).map(({ body }) => body)).toEqual([
        { approvalId },
        { approvalId }
      ]);
    });

    it.each([
      ['rejected', 'APPROVAL_REJECTED', 'PERMISSION_DENIED', 4],
      ['expired', 'APPROVAL_EXPIRED', 'FAILED_PRECONDITION', 7]
    ] as const)('stops without a retry when the approval is %s', async (status, code, category, exitCode) => {
      const cli = scripted([status]);

      expect(await cli.run('call', 'clients.delete', '{"id":"c1"}', '--wait-for-approval')).toBe(exitCode);

      expect(operationCalls(cli)).toHaveLength(1);
      expect(cli.err.map((line) => JSON.parse(line).type)).toEqual(['notice', 'error']);
      expect(JSON.parse(cli.err[0] ?? '')).toMatchObject({ type: 'notice', code: 'APPROVAL_WAITING', approvalId });
      expect(cli.errorLine()).toMatchObject({
        type: 'error',
        operationId: 'clients.delete',
        idempotencyKey: expect.any(String),
        error: {
          code,
          category,
          details: { approvalId, approvalToken: 'tok-1', reviewUrl: `https://app.moreflow.io/approvals/${approvalId}` }
        }
      });
      expect(cli.errorLine().hint).toBeUndefined();
    });

    it('times out after the approval timeout without a retry', async () => {
      const cli = scripted(['pending']);

      expect(
        await cli.run(
          'call',
          'clients.delete',
          '{"id":"c1"}',
          '--wait-for-approval',
          '--approval-timeout',
          '30',
          '--idempotency-key',
          'k1',
          '--account',
          '0b7d9c3e-8b0f-4ec0-94c5-7f6e8d9c0b1a',
          '--base-url',
          'http://localhost:4010'
        ),
        cli.err.join('\n')
      ).toBe(7);

      expect(operationCalls(cli)).toHaveLength(1);
      const resume = `moreflow call clients.delete '{"id":"c1"}' --account '0b7d9c3e-8b0f-4ec0-94c5-7f6e8d9c0b1a' --base-url 'http://localhost:4010' --idempotency-key k1`;
      expect(cli.errorLine()).toEqual({
        type: 'error',
        operationId: 'clients.delete',
        idempotencyKey: 'k1',
        error: {
          code: 'APPROVAL_WAIT_TIMEOUT',
          category: 'FAILED_PRECONDITION',
          message: expect.stringContaining('within 30s'),
          details: { approvalId, approvalToken: 'tok-1', reviewUrl: `https://app.moreflow.io/approvals/${approvalId}` }
        },
        hint: `To keep waiting on the same approval, run: ${resume} --wait-for-approval. Once it is approved, ${resume} --approval-token tok-1 runs it without a new approval.`
      });
    });

    it('refuses --approval-timeout without --wait-for-approval and with --all', async () => {
      const cli = harness(() => json({}));
      expect(await cli.run('call', 'clients.delete', '{"id":"c1"}', '--approval-timeout', '30')).toBe(2);
      expect(await cli.run('call', 'clients.list', '--all', '--wait-for-approval')).toBe(2);
      expect(cli.requests).toHaveLength(0);
    });
  });

  it('retries a transient failure with the same idempotency key, then reports the key', async () => {
    const cli = harness(apiError({ code: 'INTERNAL_ERROR', category: 'UNAVAILABLE', message: 'Try again.' }, 503));

    expect(await cli.run('call', 'x.create', '{}', '--max-retries', '1', '--idempotency-key', 'k1')).toBe(10);

    expect(cli.requests.map(({ request }) => request.headers.get('idempotency-key'))).toEqual(['k1', 'k1']);
    expect(cli.errorLine().hint).toContain('--idempotency-key k1');
  });

  it('says how to authenticate when no token is configured', async () => {
    const cli = harness(apiError({ code: 'AUTH_ERROR', category: 'UNAUTHENTICATED', message: 'Sign in.' }, 401), {
      env: { MOREFLOW_API_TOKEN: '' }
    });
    expect(await cli.run('call', 'clients.list')).toBe(3);
    expect(cli.requests[0]?.request.headers.has('authorization')).toBe(false);
    expect(cli.errorLine().hint).toContain('MOREFLOW_API_TOKEN');
  });

  it('reports a network failure as unavailable', async () => {
    const cli = harness(() => {
      throw new TypeError('fetch failed');
    });
    expect(await cli.run('call', 'clients.list', '--max-retries', '0')).toBe(10);
    expect(cli.errorLine().error).toMatchObject({ code: 'NETWORK_ERROR', category: 'UNAVAILABLE' });
  });

  it('fails with INVALID_RESPONSE when a 2xx answer is not JSON', async () => {
    const cli = harness(() => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(await cli.run('call', 'clients.list', '--max-retries', '2')).toBe(1);
    expect(cli.requests).toHaveLength(1);
    expect(cli.out).toEqual([]);
    expect(cli.errorLine()).toMatchObject({ error: { code: 'INVALID_RESPONSE', category: 'INTERNAL' }, status: 200 });
  });

  it('never prints the token', async () => {
    const cli = harness(apiError({ code: 'AUTH_ERROR', category: 'UNAUTHENTICATED', message: 'Sign in.' }, 401), {
      env: { MOREFLOW_API_TOKEN: 'mfo_test_secretsecretsecret' }
    });
    await cli.run('call', 'clients.list');
    expect([...cli.out, ...cli.err].join('\n')).not.toContain('secretsecret');
  });
});

describe('discovery commands', () => {
  it('searches operations with find', async () => {
    const page = findPageFixture(['invoices.send']);
    const cli = harness(() => json(page));

    expect(await cli.run('find', 'send', 'invoice', '--module', 'invoices', '--limit', '10')).toBe(0);

    expect(cli.requests[0]?.request.url).toBe('http://localhost:4010/operations/operations.discovery.list');
    expect(cli.requests[0]?.body).toEqual({ query: 'send invoice', module: 'invoices', limit: 10 });
    expect(JSON.parse(cli.out[0] ?? '')).toEqual(page);
  });

  it('streams every find result across pages with --all, from a --cursor', async () => {
    const cli = harness((_request, body) =>
      (body as { cursor?: string }).cursor === 'start'
        ? json(findPageFixture(['clients.create', 'clients.get'], 'next'))
        : json(findPageFixture(['clients.list']))
    );
    expect(await cli.run('find', '--module', 'clients', '--cursor', 'start', '--all')).toBe(0);
    expect(cli.requests.map((entry) => entry.body)).toEqual([
      { module: 'clients', cursor: 'start' },
      { module: 'clients', cursor: 'next' }
    ]);
    expect(cli.out.map((line) => JSON.parse(line).id)).toEqual(['clients.create', 'clients.get', 'clients.list']);
  });

  it('stops find --all after --max-items', async () => {
    const cli = harness(() => json(findPageFixture(['a.x', 'b.x', 'c.x'], 'next')));
    expect(await cli.run('find', '--all', '--max-items', '2')).toBe(0);
    expect(cli.out).toHaveLength(2);
    expect(cli.requests).toHaveLength(1);
  });

  it('prints the modules page verbatim', async () => {
    const page = modulesPageFixture([clientsModule]);
    const cli = harness(() => json(page));
    expect(await cli.run('modules')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('http://localhost:4010/operations/operations.modules.list');
    expect(cli.requests[0]?.body).toEqual({});
    expect(JSON.parse(cli.out[0] ?? '')).toEqual(page);
  });

  it('streams every module across pages with --all', async () => {
    const cli = harness((_request, body) =>
      (body as { cursor?: string }).cursor
        ? json(modulesPageFixture([dealsModule]))
        : json(modulesPageFixture([clientsModule], 'next'))
    );
    expect(await cli.run('modules', '--all', '--limit', '1')).toBe(0);
    expect(cli.requests.map((entry) => entry.body)).toEqual([{ limit: 1 }, { limit: 1, cursor: 'next' }]);
    expect(cli.out.map((line) => JSON.parse(line))).toEqual([clientsModule, dealsModule]);
  });

  it('fails modules --all on a repeating cursor instead of looping forever', async () => {
    const cli = harness(() => json(modulesPageFixture([clientsModule], 'same')));
    expect(await cli.run('modules', '--all')).not.toBe(0);
    expect(cli.requests).toHaveLength(2);
    expect(cli.errorLine().error.message).toContain('cursor repeated');
  });

  const contract = describeContractFixture;

  it('prints the level 1 contract verbatim', async () => {
    const cli = harness(() => json(contract));
    expect(await cli.run('describe', 'clients.create')).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ id: 'clients.create' });
    expect(JSON.parse(cli.out[0] ?? '')).toEqual(contract);
  });

  it('asks for level 2 with --related', async () => {
    const cli = harness(() => json(contract));
    expect(await cli.run('describe', 'clients.create', '--related')).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ id: 'clients.create', level: 2 });
  });

  it('asks for level 2 with the output schema and platform errors with --full', async () => {
    const cli = harness(() => json(contract));
    expect(await cli.run('describe', 'clients.create', '--full')).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ id: 'clients.create', level: 2, include: ['output_schema', 'platform_errors'] });
    expect(JSON.parse(cli.out[0] ?? '')).toEqual(contract);
  });
});

describe('command line', () => {
  it('prints the overview without a command and the version with --version', async () => {
    const cli = harness(() => json({}));
    expect(await cli.run()).toBe(0);
    expect(cli.out[0]).toContain('moreflow call <operationId> [input]');
    expect(await cli.run('--version')).toBe(0);
    expect(cli.out[1]).toBe('1.2.3');
    expect(cli.requests).toEqual([]);
  });

  it('prints one command’s help with --help and with help <command>', async () => {
    const cli = harness(() => json({}));
    await cli.run('call', '--help');
    await cli.run('help', 'describe');
    expect(cli.out[0]).toContain('--idempotency-key');
    expect(cli.out[1]).toContain('--related');
  });

  it.each([
    [['frobnicate'], 'Unknown command frobnicate'],
    [['call', 'x.y', '--frobnicate'], 'Unknown option'],
    [['describe', 'x.y', '--all'], 'moreflow describe does not take --all'],
    [['call'], 'Name the operation to call'],
    [['call', 'x.y', '{}', '{}'], 'takes one input argument'],
    [['call', 'x.y', '--timeout-ms', 'soon'], '--timeout-ms must be an integer'],
    [['call', 'x.y', '--max-items', '5'], '--max-items applies only with --all'],
    [['find', '--max-items', '5'], '--max-items applies only with --all'],
    [['modules', 'extra'], 'moreflow modules takes no arguments'],
    [['call', 'x.y', '--all', '--confirm'], 'cannot be combined with write options']
  ])('refuses %j as a usage error', async (argv, message) => {
    const cli = harness(() => json({}));
    expect(await cli.run(...argv)).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.errorLine().error).toMatchObject({ code: 'CLI_USAGE' });
    expect(cli.errorLine().error.message).toContain(message);
  });

  it('sends a token only over TLS or to a loopback runtime', async () => {
    const cli = harness(() => json({}), { env: { MOREFLOW_API_BASE_URL: 'http://api.example.com' } });
    expect(await cli.run('call', 'clients.list')).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(await cli.run('call', 'clients.list', '--base-url', 'https://dev-api.moreflow.io')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('https://dev-api.moreflow.io/operations/clients.list');
  });
});

describe('recovery with missing fields', () => {
  it('names the fields the recovery call still needs', async () => {
    const cli = harness(() =>
      json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            category: 'INVALID_ARGUMENT',
            message: 'Operation input is invalid.',
            requestId: 'req_1',
            recovery: { operation: 'clients.create', args: { firstName: 'Ada' }, requiredFields: ['lastName'] }
          }
        },
        400,
        { 'x-request-id': 'req_1' }
      )
    );

    expect(await cli.run('call', 'clients.create', '{"firstName":"Ada"}')).toBe(6);

    const report = cli.errorLine();
    expect(report.next).toBe(`moreflow call clients.create '{"firstName":"Ada"}'`);
    expect(report.hint).toBe(
      'Add lastName to the input of the next command. moreflow describe clients.create shows what each field takes.'
    );
    expect(report.requestId).toBeUndefined();
    expect(report.error.requestId).toBe('req_1');
  });
});

describe('token profiles', () => {
  const storePath = '/home/tester/.config/moreflow/config.json';
  const caller = apiTokenCaller;
  const noEnvironmentToken = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' };
  const store = (activeProfile: string | null, profiles: Record<string, { baseUrl: string; token: string }>) =>
    JSON.stringify({ version: 1, activeProfile, profiles });

  it('verifies a piped token against the API, then saves it as the active profile', async () => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'mfo_live_abcdefghij\n' });

    expect(await cli.run('auth', 'login', '--with-token')).toBe(0);

    expect(cli.requests[0]?.request.url).toBe('https://api.moreflow.io/operations/operations.caller.get');
    expect(cli.requests[0]?.request.headers.get('authorization')).toBe('Bearer mfo_live_abcdefghij');
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({ profile: 'default', baseUrl: 'https://api.moreflow.io', account: null, caller });
    expect(JSON.parse(cli.files.get(storePath) ?? '')).toEqual({
      version: 1,
      activeProfile: 'default',
      profiles: { default: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij' } }
    });
  });

  it('asks for the token at a terminal and keeps other profiles', async () => {
    const cli = harness(() => json(caller), {
      env: noEnvironmentToken,
      typedSecret: 'mfo_test_zyxwvutsrq',
      files: { [storePath]: store('default', { default: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij' } }) }
    });

    expect(await cli.run('auth', 'login', '--with-token', '--profile', 'dev', '--base-url', 'https://dev-api.moreflow.io/')).toBe(0);

    const saved = JSON.parse(cli.files.get(storePath) ?? '') as { activeProfile: string; profiles: Record<string, unknown> };
    expect(saved.activeProfile).toBe('dev');
    expect(saved.profiles).toEqual({
      default: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij' },
      dev: { baseUrl: 'https://dev-api.moreflow.io', token: 'mfo_test_zyxwvutsrq' }
    });
  });

  it('saves nothing when the API rejects the token', async () => {
    const cli = harness(() => json({ error: { code: 'AUTH_ERROR', category: 'UNAUTHENTICATED', message: 'Unknown token.' } }, 401), {
      env: noEnvironmentToken,
      stdin: 'mfo_live_abcdefghij'
    });
    expect(await cli.run('auth', 'login', '--with-token')).toBe(3);
    expect(cli.files.has(storePath)).toBe(false);
  });

  it.each([
    ['a live token to another host', 'mfo_live_abcdefghij', 'https://dev-api.moreflow.io', 'sent only to https://api.moreflow.io'],
    ['a test token to production', 'mfo_test_abcdefghij', 'https://api.moreflow.io', 'does not work on https://api.moreflow.io'],
    ['no token', '   ', 'https://api.moreflow.io', 'No token was given']
  ])('refuses %s before any request', async (_name, token, baseUrl, message) => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: token });
    expect(await cli.run('auth', 'login', '--with-token', '--base-url', baseUrl)).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.files.has(storePath)).toBe(false);
    expect(cli.errorLine().error.message).toContain(message);
  });

  const twoProfiles = {
    [storePath]: store('default', {
      default: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij' },
      dev: { baseUrl: 'https://dev-api.moreflow.io', token: 'mfo_test_zyxwvutsrq' }
    })
  };

  it('calls with the active profile, and with another one through --profile or MOREFLOW_PROFILE', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: twoProfiles });

    await cli.run('call', 'clients.list');
    await cli.run('call', 'clients.list', '--profile', 'dev');
    const viaEnvironment = harness(() => json({}), { env: { ...noEnvironmentToken, MOREFLOW_PROFILE: 'dev' }, files: twoProfiles });
    await viaEnvironment.run('call', 'clients.list');

    expect(cli.requests.map(({ request }) => [request.url, request.headers.get('authorization')])).toEqual([
      ['https://api.moreflow.io/operations/clients.list', 'Bearer mfo_live_abcdefghij'],
      ['https://dev-api.moreflow.io/operations/clients.list', 'Bearer mfo_test_zyxwvutsrq']
    ]);
    expect(viaEnvironment.requests[0]?.request.url).toBe('https://dev-api.moreflow.io/operations/clients.list');
  });

  it('repeats --profile, --account and --base-url in the next and hint commands', async () => {
    const cli = harness(
      () =>
        json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              category: 'INVALID_ARGUMENT',
              message: 'Operation input is invalid.',
              recovery: { operation: 'clients.create', args: { firstName: 'Ada' }, requiredFields: ['lastName'] }
            }
          },
          400
        ),
      { env: noEnvironmentToken, files: twoProfiles }
    );

    expect(await cli.run('call', 'clients.create', '{"firstName":"Ada"}', '--profile', 'dev', '--account', '1c8e0d4f-9c1a-4fd1-a5d6-8a7f9e0d1c2b')).toBe(6);

    const flags = `--profile 'dev' --account '1c8e0d4f-9c1a-4fd1-a5d6-8a7f9e0d1c2b'`;
    expect(cli.errorLine()).toMatchObject({
      type: 'error',
      error: { code: 'VALIDATION_ERROR', category: 'INVALID_ARGUMENT' },
      next: `moreflow call clients.create '{"firstName":"Ada"}' ${flags}`,
      hint: `Add lastName to the input of the next command. moreflow describe clients.create ${flags} shows what each field takes.`
    });
  });

  it('repeats the target flags in a confirmation hint', async () => {
    const cli = harness(
      () => json({ error: { code: 'CONFIRMATION_REQUIRED', category: 'FAILED_PRECONDITION', message: 'Confirm first.' } }, 409),
      { env: noEnvironmentToken, files: twoProfiles }
    );

    expect(await cli.run('call', 'clients.delete', '{"id":"c1"}', '--profile', 'dev', '--base-url', 'https://dev-api.moreflow.io', '--idempotency-key', 'k1')).toBe(7);

    expect(cli.errorLine().hint).toContain(
      `moreflow call clients.delete '{"id":"c1"}' --profile 'dev' --base-url 'https://dev-api.moreflow.io' --idempotency-key k1 --confirm`
    );
  });

  it('prefers MOREFLOW_API_TOKEN over the active profile, and --profile over both', async () => {
    const cli = harness(() => json({}), {
      env: { MOREFLOW_API_TOKEN: 'mfo_test_fromenvironment', MOREFLOW_API_BASE_URL: 'https://dev-api.moreflow.io' },
      files: twoProfiles
    });

    await cli.run('call', 'clients.list');
    await cli.run('call', 'clients.list', '--profile', 'dev');

    expect(cli.requests.map(({ request }) => request.headers.get('authorization'))).toEqual([
      'Bearer mfo_test_fromenvironment',
      'Bearer mfo_test_zyxwvutsrq'
    ]);
  });

  it('never sends a profile’s live token to a base URL of another environment', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: twoProfiles });
    expect(await cli.run('call', 'clients.list', '--base-url', 'https://dev-api.moreflow.io')).toBe(2);
    expect(cli.requests).toEqual([]);
  });

  it('reports who the credential is with whoami', async () => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, files: twoProfiles });
    expect(await cli.run('whoami', '--profile', 'dev')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('https://dev-api.moreflow.io/operations/operations.caller.get');
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({
      profile: 'dev',
      tokenSource: 'profile',
      baseUrl: 'https://dev-api.moreflow.io',
      targetAccount: null,
      caller
    });
  });

  it('lists profiles without a request and without printing a token', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: twoProfiles });

    expect(await cli.run('auth', 'status')).toBe(0);

    expect(cli.requests).toEqual([]);
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({
      activeProfile: 'default',
      environmentToken: false,
      targetAccount: null,
      profiles: [
        { name: 'default', baseUrl: 'https://api.moreflow.io', kind: 'api_token', tokenPrefix: 'mfo_live_abc…' },
        { name: 'dev', baseUrl: 'https://dev-api.moreflow.io', kind: 'api_token', tokenPrefix: 'mfo_test_zyx…' }
      ],
      path: storePath
    });
    expect(cli.out.join('\n')).not.toContain('abcdefghij');
  });

  it('switches the active profile and forgets one on logout', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: twoProfiles });

    expect(await cli.run('auth', 'use', 'dev')).toBe(0);
    expect((JSON.parse(cli.files.get(storePath) ?? '') as { activeProfile: string }).activeProfile).toBe('dev');

    expect(await cli.run('auth', 'logout')).toBe(0);
    expect(JSON.parse(cli.files.get(storePath) ?? '')).toEqual({
      version: 1,
      activeProfile: null,
      profiles: { default: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij' } }
    });
    expect(cli.requests).toEqual([]);
  });

  it.each([
    [['auth'], 'Use moreflow auth login, status, use <profile> or logout'],
    [['auth', 'use'], 'Name the profile'],
    [['auth', 'use', 'nope'], 'There is no profile nope'],
    [['auth', 'logout', '--profile', 'nope'], 'There is no profile nope'],
    [['auth', 'status', 'extra'], 'takes no further arguments'],
    [['call', 'clients.list', '--profile', 'nope'], 'There is no profile nope'],
    [['call', 'clients.list', '--profile', '../etc'], 'A profile name is']
  ])('refuses %j as a usage error', async (argv, message) => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: twoProfiles });
    expect(await cli.run(...argv)).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.errorLine().error.message).toContain(message);
  });

  it('keeps profiles under XDG_CONFIG_HOME when it is set', async () => {
    const cli = harness(() => json(caller), { env: { ...noEnvironmentToken, XDG_CONFIG_HOME: '/xdg' }, stdin: 'mfo_live_abcdefghij' });
    await cli.run('auth', 'login', '--with-token');
    expect([...cli.files.keys()]).toEqual(['/xdg/moreflow/config.json']);
  });
});

describe('browser login', () => {
  const api = 'https://api.moreflow.io';
  const storePath = '/home/tester/.config/moreflow/config.json';
  const noEnvironmentToken = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' };
  const caller = oauthGrantCaller;
  const protectedResource = { resource: `${api}/mcp`, authorization_servers: [api] };
  const serverMetadata = {
    issuer: api,
    authorization_endpoint: `${api}/oauth2/authorize`,
    device_authorization_endpoint: `${api}/oauth2/device_authorization`,
    token_endpoint: `${api}/oauth2/token`,
    registration_endpoint: `${api}/oauth2/register`,
    revocation_endpoint: `${api}/oauth2/revoke`,
    grant_types_supported: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
    scopes_supported: ['clients:read', 'clients:write', 'offline_access']
  };

  /** A minimal authorization server and API behind the CLI's fetch. */
  function server(
    overrides: {
      token?: (body: Record<string, string>) => Response;
      metadata?: Record<string, unknown>;
      device?: Record<string, unknown>;
    } = {}
  ): Responder {
    let rotation = 0;
    return (request, body) => {
      const path = new URL(request.url).pathname;
      if (path === '/.well-known/oauth-protected-resource') return json(protectedResource);
      if (path === '/.well-known/oauth-authorization-server') return json({ ...serverMetadata, ...overrides.metadata });
      if (path === '/oauth2/register') return json({ client_id: 'cli-client-1' }, 201);
      if (path === '/oauth2/device_authorization') {
        return json({
          device_code: 'device-code-1',
          user_code: 'BCDF-GHJK',
          verification_uri: 'https://app.moreflow.io/oauth2/device',
          verification_uri_complete: 'https://app.moreflow.io/oauth2/device?user_code=BCDF-GHJK',
          expires_in: 900,
          interval: 5,
          ...overrides.device
        });
      }
      if (path === '/oauth2/token') {
        if (overrides.token) return overrides.token(body as Record<string, string>);
        rotation += 1;
        return json({ access_token: `mfo_oauth_access${rotation}`, refresh_token: `refresh${rotation}`, expires_in: 3600, token_type: 'Bearer', scope: 'clients:read offline_access' });
      }
      if (path === '/oauth2/revoke') return json({});
      if (path === '/operations/operations.caller.get') return json(caller);
      return json({ items: [], nextCursor: null });
    };
  }
  const approve: Browser = (url) => ({ code: 'auth-code-1', state: url.searchParams.get('state') ?? '', iss: api });
  const savedLogin = (expiresAt: number) =>
    JSON.stringify({
      version: 1,
      activeProfile: 'default',
      profiles: {
        default: {
          baseUrl: api,
          oauth: {
            issuer: api,
            oauthClientId: 'cli-client-1',
            tokenEndpoint: `${api}/oauth2/token`,
            revocationEndpoint: `${api}/oauth2/revoke`,
            accessToken: 'mfo_oauth_saved',
            refreshToken: 'refresh-saved',
            expiresAt,
            scope: 'clients:read offline_access'
          }
        }
      }
    });
  const requestTo = (cli: ReturnType<typeof harness>, path: string) =>
    cli.requests.filter(({ request }) => new URL(request.url).pathname === path);

  it('registers a public native client, authorizes with PKCE on the loopback port and saves the login', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, browser: approve });

    expect(await cli.run('auth', 'login')).toBe(0);

    expect(requestTo(cli, '/oauth2/register')[0]?.body).toMatchObject({
      client_name: 'Moreflow CLI',
      redirect_uris: ['http://127.0.0.1/callback'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
      grant_types: ['authorization_code', 'refresh_token']
    });
    const authorization = new URL(cli.opened[0] ?? '');
    expect(`${authorization.origin}${authorization.pathname}`).toBe(`${api}/oauth2/authorize`);
    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'cli-client-1',
      redirect_uri: 'http://127.0.0.1:50123/callback',
      scope: 'clients:read clients:write offline_access',
      resource: `${api}/mcp`,
      code_challenge_method: 'S256'
    });
    const exchange = requestTo(cli, '/oauth2/token')[0]?.body as Record<string, string>;
    expect(exchange).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'cli-client-1',
      code: 'auth-code-1',
      redirect_uri: 'http://127.0.0.1:50123/callback'
    });
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(exchange.code_verifier ?? '').digest('base64url')).toBe(
      authorization.searchParams.get('code_challenge')
    );
    expect(requestTo(cli, '/operations/operations.caller.get')[0]?.request.headers.get('authorization')).toBe('Bearer mfo_oauth_access1');
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({ profile: 'default', baseUrl: api, account: null, caller });
    expect((JSON.parse(cli.files.get(storePath) ?? '') as { profiles: Record<string, unknown> }).profiles.default).toMatchObject({
      baseUrl: api,
      oauth: { grant: 'authorization_code', issuer: api, oauthClientId: 'cli-client-1', accessToken: 'mfo_oauth_access1', refreshToken: 'refresh1' }
    });
    expect(cli.listenerClosed()).toBe(true);
    expect(cli.out.join('\n')).not.toContain('mfo_oauth_access1');
  });

  it('signs in with RFC 8628 device authorization with --no-browser, without a browser or loopback listener', async () => {
    let polls = 0;
    const cli = harness(
      server({
        token: (body) => {
          expect(body).toEqual({
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            client_id: 'cli-client-1',
            device_code: 'device-code-1'
          });
          polls += 1;
          if (polls === 1) return json({ error: 'authorization_pending', error_description: 'Still waiting.' }, 400);
          if (polls === 2) return json({ error: 'slow_down', error_description: 'Back off.' }, 400);
          return json({
            access_token: 'mfo_oauth_device1',
            refresh_token: 'refresh_device1',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'clients:read offline_access'
          });
        }
      }),
      { env: noEnvironmentToken }
    );
    cli.io.listenForCallback = () => Promise.reject(new Error('device login must not bind a loopback port'));
    expect(await cli.run('auth', 'login', '--no-browser')).toBe(0);
    expect(cli.opened).toEqual([]);
    expect(requestTo(cli, '/oauth2/register')[0]?.body).toEqual({
      client_name: 'Moreflow CLI',
      software_id: '@moreflow/cli',
      software_version: '1.2.3',
      token_endpoint_auth_method: 'none',
      application_type: 'native',
      grant_types: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']
    });
    expect(requestTo(cli, '/oauth2/device_authorization')[0]?.body).toEqual({
      client_id: 'cli-client-1',
      scope: 'clients:read clients:write offline_access',
      resource: `${api}/mcp`
    });
    expect(JSON.parse(cli.err[0] ?? '')).toMatchObject({
      type: 'notice',
      code: 'OAUTH_DEVICE_AUTHORIZE',
      userCode: 'BCDF-GHJK',
      verificationUri: 'https://app.moreflow.io/oauth2/device',
      verificationUriComplete: 'https://app.moreflow.io/oauth2/device?user_code=BCDF-GHJK',
      expiresIn: 900
    });
    expect(cli.sleeps).toEqual([5_000, 5_000, 10_000]);
    expect(requestTo(cli, '/operations/operations.caller.get')[0]?.request.headers.get('authorization')).toBe('Bearer mfo_oauth_device1');
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({ profile: 'default', baseUrl: api, account: null, caller });
    expect(cli.out.join('\n')).not.toContain('mfo_oauth_device1');
  });

  it('keeps polling the device login through a dropped connection and lists it as a device_code login', async () => {
    let polls = 0;
    const cli = harness(
      server({
        token: () => {
          polls += 1;
          if (polls <= 2) throw new TypeError('fetch failed');
          return json({ access_token: 'mfo_oauth_device1', refresh_token: 'refresh_device1', expires_in: 3600, scope: 'clients:read offline_access' });
        }
      }),
      { env: noEnvironmentToken }
    );
    expect(await cli.run('auth', 'login', '--no-browser')).toBe(0);
    expect(polls).toBe(3);
    expect((JSON.parse(cli.files.get(storePath) ?? '') as { profiles: Record<string, unknown> }).profiles.default).toMatchObject({
      oauth: { grant: 'device_code', accessToken: 'mfo_oauth_device1' }
    });
    expect(await cli.run('auth', 'status')).toBe(0);
    expect(JSON.parse(cli.out[1] ?? '').profiles).toEqual([{ name: 'default', baseUrl: api, kind: 'device_code' }]);
  });

  it('stops polling a device login whose code expired while the connection was down', async () => {
    const cli = harness(
      server({
        token: () => {
          throw new TypeError('fetch failed');
        }
      }),
      { env: noEnvironmentToken }
    );
    expect(await cli.run('auth', 'login', '--no-browser')).toBe(3);
    expect(cli.errorLine().error.code).toBe('OAUTH_EXPIRED_TOKEN');
    expect(cli.files.has(storePath)).toBe(false);
  });

  it.each([
    [{ verification_uri: 'javascript:alert(1)' }, 'verification_uri that is not an http(s) URL'],
    [{ verification_uri_complete: 'file:///etc/passwd' }, 'verification_uri_complete that is not an http(s) URL'],
    [{ verification_uri: 'not a url' }, 'verification_uri that is not a URL']
  ])('refuses a device authorization with %j', async (device, message) => {
    const cli = harness(server({ device }), { env: noEnvironmentToken });
    expect(await cli.run('auth', 'login', '--no-browser')).toBe(3);
    expect(cli.errorLine().error).toMatchObject({ code: 'OAUTH_DEVICE_AUTHORIZATION_FAILED' });
    expect(cli.errorLine().error.message).toContain(message);
    expect(cli.err.join('\n')).not.toContain('OAUTH_DEVICE_AUTHORIZE"');
    expect(requestTo(cli, '/oauth2/token')).toEqual([]);
  });

  it.each([
    ['access_denied', 'OAUTH_ACCESS_DENIED'],
    ['expired_token', 'OAUTH_EXPIRED_TOKEN']
  ])('stops the device login on %s without saving a profile', async (error, code) => {
    const cli = harness(server({ token: () => json({ error, error_description: 'No.' }, 400) }), { env: noEnvironmentToken });
    expect(await cli.run('auth', 'login', '--no-browser')).toBe(3);
    expect(cli.errorLine().error.code).toBe(code);
    expect(cli.files.has(storePath)).toBe(false);
  });

  it('refuses the device login when the server does not offer the device grant', async () => {
    const cli = harness(server({ metadata: { device_authorization_endpoint: undefined } }), { env: noEnvironmentToken });
    expect(await cli.run('auth', 'login', '--no-browser')).toBe(3);
    expect(cli.errorLine().error.code).toBe('OAUTH_UNSUPPORTED_GRANT_TYPE');
    expect(requestTo(cli, '/oauth2/register')).toEqual([]);
  });

  it.each([
    ['a response for another login', () => ({ code: 'c', state: 'someone-elses-state', iss: api }), 'OAUTH_STATE_MISMATCH'],
    ['a response from another issuer', (url: URL) => ({ code: 'c', state: url.searchParams.get('state') ?? '', iss: 'https://evil.example' }), 'OAUTH_ISSUER_MISMATCH'],
    ['a refused consent', (url: URL) => ({ error: 'access_denied', error_description: 'The user denied the request.', state: url.searchParams.get('state') ?? '' }), 'OAUTH_ACCESS_DENIED']
  ] as Array<[string, Browser, string]>)('saves nothing after %s', async (_name, browser, code) => {
    const cli = harness(server(), { env: noEnvironmentToken, browser });
    expect(await cli.run('auth', 'login')).toBe(3);
    expect(cli.errorLine()).toMatchObject({ type: 'error', error: { code, category: 'UNAUTHENTICATED' } });
    expect(requestTo(cli, '/oauth2/token')).toEqual([]);
    expect(cli.files.has(storePath)).toBe(false);
    expect(cli.listenerClosed()).toBe(true);
  });

  it('reports an unreachable authorization server as OAUTH_NETWORK_ERROR and unavailable', async () => {
    const cli = harness(
      () => {
        throw new TypeError('fetch failed');
      },
      { env: noEnvironmentToken, browser: approve }
    );
    expect(await cli.run('auth', 'login')).toBe(10);
    expect(cli.err).toHaveLength(1);
    expect(cli.errorLine()).toMatchObject({ type: 'error', error: { code: 'OAUTH_NETWORK_ERROR', category: 'UNAVAILABLE' } });
  });

  it('refuses a server whose login is not the API itself or lacks PKCE', async () => {
    const foreign = harness(server({ metadata: { token_endpoint: 'https://evil.example/token' } }), { env: noEnvironmentToken, browser: approve });
    expect(await foreign.run('auth', 'login')).toBe(3);
    expect(foreign.errorLine().error.message).toContain('is not on the issuer');
    const noPkce = harness(server({ metadata: { code_challenge_methods_supported: ['plain'] } }), { env: noEnvironmentToken, browser: approve });
    expect(await noPkce.run('auth', 'login')).toBe(3);
    expect(requestTo(noPkce, '/oauth2/register')).toEqual([]);
  });

  it('calls with the saved access token while it is fresh', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(harnessStart + 30 * 60_000) } });
    expect(await cli.run('call', 'clients.list')).toBe(0);
    expect(requestTo(cli, '/oauth2/token')).toEqual([]);
    expect(requestTo(cli, '/operations/clients.list')[0]?.request.headers.get('authorization')).toBe('Bearer mfo_oauth_saved');
  });

  it('rotates an expiring login before the call and saves both new tokens', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(harnessStart + 5_000) } });

    expect(await cli.run('call', 'clients.list')).toBe(0);

    expect(requestTo(cli, '/oauth2/token')[0]?.body).toEqual({ grant_type: 'refresh_token', client_id: 'cli-client-1', refresh_token: 'refresh-saved' });
    expect(requestTo(cli, '/operations/clients.list')[0]?.request.headers.get('authorization')).toBe('Bearer mfo_oauth_access1');
    const saved = JSON.parse(cli.files.get(storePath) ?? '') as { profiles: { default: { oauth: Record<string, unknown> } } };
    expect(saved.profiles.default.oauth).toMatchObject({ accessToken: 'mfo_oauth_access1', refreshToken: 'refresh1', oauthClientId: 'cli-client-1' });
    expect(saved.profiles.default.oauth.expiresAt as number).toBeGreaterThan(harnessStart + 50 * 60_000);
  });

  it('refreshes an access token that expires between pages of --all, then reuses it', async () => {
    const start = harnessStart;
    const api = server();
    const cli = harness(
      (request, body) => {
        if (new URL(request.url).pathname !== '/operations/clients.list') return api(request, body);
        const cursor = (body as { cursor?: string }).cursor;
        if (cursor === undefined) {
          // The saved token passes the 60 s margin for page 1 and is past it before page 2.
          cli.setClock(start + 10_000);
          return json({ items: [{ n: 1 }], nextCursor: 'p2' });
        }
        return json({ items: [{ n: cursor === 'p2' ? 2 : 3 }], nextCursor: cursor === 'p2' ? 'p3' : null });
      },
      { env: noEnvironmentToken, files: { [storePath]: savedLogin(start + 65_000) } }
    );

    expect(await cli.run('call', 'clients.list', '--all')).toBe(0);

    expect(cli.out).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
    expect(requestTo(cli, '/operations/clients.list').map(({ request }) => request.headers.get('authorization'))).toEqual([
      'Bearer mfo_oauth_saved',
      'Bearer mfo_oauth_access1',
      'Bearer mfo_oauth_access1'
    ]);
    expect(requestTo(cli, '/oauth2/token')).toHaveLength(1);
  });

  it('asks for a new login when the refresh token is no longer accepted, without calling the API', async () => {
    const cli = harness(
      server({ token: () => json({ error: 'invalid_grant', error_description: 'invalid refresh token' }, 400) }),
      { env: noEnvironmentToken, files: { [storePath]: savedLogin(harnessStart - 1_000) } }
    );
    expect(await cli.run('call', 'clients.list')).toBe(3);
    expect(cli.errorLine().error).toEqual({
      code: 'OAUTH_LOGIN_REQUIRED',
      category: 'UNAUTHENTICATED',
      message: 'The login of profile default has expired or was revoked. Run moreflow auth login --profile default.'
    });
    expect(requestTo(cli, '/operations/clients.list')).toEqual([]);
  });

  it('never sends a browser login to another API', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(harnessStart + 30 * 60_000) } });
    expect(await cli.run('call', 'clients.list', '--base-url', 'https://dev-api.moreflow.io')).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.errorLine().error.message).toContain('is a browser login at https://api.moreflow.io');
  });

  it('ends the grant on the server at logout and lists the login without tokens', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(harnessStart + 30 * 60_000) } });

    expect(await cli.run('auth', 'status')).toBe(0);
    expect(JSON.parse(cli.out[0] ?? '').profiles).toEqual([{ name: 'default', baseUrl: api, kind: 'browser_login' }]);
    expect(cli.out[0]).not.toContain('refresh-saved');

    expect(await cli.run('auth', 'logout')).toBe(0);
    expect(requestTo(cli, '/oauth2/revoke')[0]?.body).toEqual({ token: 'refresh-saved', token_type_hint: 'refresh_token', client_id: 'cli-client-1' });
    expect(JSON.parse(cli.out[1] ?? '')).toEqual({ removedProfile: 'default', revoked: true });
    expect(JSON.parse(cli.files.get(storePath) ?? '')).toEqual({ version: 1, activeProfile: null, profiles: {} });
  });

  it.each([
    [['auth', 'status', '--no-browser'], 'moreflow auth status does not take --no-browser'],
    [['auth', 'use', 'default', '--with-token'], 'moreflow auth use does not take --with-token'],
    [['auth', 'login', '--with-token', '--no-browser'], 'Pass one of them'],
    [['auth', 'login', '--oauth'], "Unknown option '--oauth'"],
    [['call', 'clients.list', '--with-token'], 'moreflow call does not take --with-token']
  ])('refuses %j as a usage error', async (argv, message) => {
    const cli = harness(server(), { env: noEnvironmentToken });
    expect(await cli.run(...argv)).toBe(2);
    expect(cli.errorLine().error.message).toContain(message);
  });
});

describe('sandbox trial', () => {
  const storePath = '/home/tester/.config/moreflow/config.json';
  const api = 'https://dev-api.moreflow.io';
  const noEnvironmentToken = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' };
  const sandbox = {
    kind: 'agent_trial',
    sandboxAccountId: 'acc-trial',
    accountSlug: 'trial-abc',
    locale: 'de',
    expiresAt: '2026-12-06T11:00:00.000Z',
    idleExpiresAt: '2026-12-06T10:00:00.000Z',
    mcpUrl: `${api}/mcp`,
    platformMcpUrl: `${api}/platform/mcp`,
    signupUrl: 'https://dev.moreflow.io/signup'
  };
  const trial = {
    sandboxAccountId: 'acc-trial',
    accountSlug: 'trial-abc',
    locale: 'de',
    kind: 'agent_trial',
    expiresAt: sandbox.expiresAt,
    idleExpiresAt: sandbox.idleExpiresAt,
    apiToken: 'mfo_test_trialsecret123',
    tokenPrefix: 'mfo_test_tri',
    mcpUrl: sandbox.mcpUrl,
    platformMcpUrl: sandbox.platformMcpUrl,
    apiBaseUrl: api,
    upgrade: { platformMcpUrl: sandbox.platformMcpUrl, signupCheckoutTool: 'moreflow_start_signup_checkout', signupUrl: sandbox.signupUrl },
    limits: { hardTtlSeconds: 7200, idleTtlSeconds: 3600, aiSpendMicroEuros: 0, mutationsLimit: 1600 }
  };
  const live = { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij' };
  const files = (activeProfile: string, profiles: Record<string, unknown>) => ({
    [storePath]: JSON.stringify({ version: 1, activeProfile, profiles })
  });
  const withTrial = files('sandbox', { default: live, sandbox: { baseUrl: api, token: trial.apiToken, sandbox } });

  it('creates a trial anonymously, saves it as the active sandbox profile and never prints the token', async () => {
    const cli = harness(() => json(trial), { env: noEnvironmentToken, files: files('default', { default: live }) });

    expect(await cli.run('sandbox', 'start', '--locale', 'de', '--base-url', api)).toBe(0);

    const [{ request, body }] = cli.requests as [{ request: Request; body: unknown }];
    expect(request.url).toBe(`${api}/operations/sandbox.agentTrial.create`);
    expect(request.headers.get('authorization')).toBeNull();
    expect(body).toEqual({ locale: 'de' });
    expect(JSON.parse(cli.files.get(storePath) ?? '')).toEqual({
      version: 1,
      activeProfile: 'sandbox',
      profiles: { default: live, sandbox: { baseUrl: api, token: trial.apiToken, sandbox } }
    });
    const printed = JSON.parse(cli.out[0] ?? '');
    expect(printed).toMatchObject({
      profile: 'sandbox',
      tokenPrefix: 'mfo_test_tri',
      sandbox: { mode: 'sandbox', kind: 'agent_trial', accountSlug: 'trial-abc', expired: false, upgrade: { signupCheckoutTool: 'moreflow_start_signup_checkout' } }
    });
    expect(printed.notes.join(' ')).toContain('EUR 0');
    expect(printed.notes.join(' ')).toContain(`The trial token is saved in profile sandbox and never printed`);
    expect(printed.notes.join(' ')).toContain(storePath);
    expect(cli.out.join('\n')).not.toContain('trialsecret');
  });

  it('defaults to en and honours --profile', async () => {
    const cli = harness(() => json({ ...trial, locale: 'en' }), { env: noEnvironmentToken });
    expect(await cli.run('sandbox', 'start', '--profile', 'try1', '--base-url', api)).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ locale: 'en' });
    expect(JSON.parse(cli.files.get(storePath) ?? '').activeProfile).toBe('try1');
  });

  it('never overwrites a live profile with a trial', async () => {
    const cli = harness(() => json(trial), { env: noEnvironmentToken, files: files('default', { default: live }) });
    expect(await cli.run('sandbox', 'start', '--profile', 'default', '--base-url', api)).toBe(2);
    expect(cli.requests).toEqual([]);
  });

  it('shows the trial of the active profile without a request', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: withTrial });
    expect(await cli.run('sandbox', 'status')).toBe(0);
    expect(cli.requests).toEqual([]);
    expect(JSON.parse(cli.out[0] ?? '')).toMatchObject({ profile: 'sandbox', active: true, baseUrl: api, sandbox: { ...sandbox, expired: false } });
  });

  it('reports a trial past its hard expiry as expired', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: withTrial });
    await cli.io.sleep(2 * 60 * 60 * 1000);
    await cli.run('sandbox', 'status');
    expect(JSON.parse(cli.out[0] ?? '').sandbox.expired).toBe(true);
  });

  it('never reports a trial expired before its hard expiry: calls slide the idle expiry on the server', async () => {
    const cli = harness(() => json({ account: { name: 'Trial' } }), { env: noEnvironmentToken, files: withTrial });
    await cli.io.sleep(90 * 60 * 1000);
    await cli.run('sandbox', 'status');
    expect(JSON.parse(cli.out[0] ?? '').sandbox).toMatchObject({ idleExpiresAt: sandbox.idleExpiresAt, expired: false });
    await cli.run('whoami');
    expect(JSON.parse(cli.out[1] ?? '').sandbox.expired).toBe(false);
  });

  it('ends the trial with its own token and an idempotency key, then forgets it', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: withTrial });

    expect(await cli.run('sandbox', 'end')).toBe(0);

    const [{ request, body }] = cli.requests as [{ request: Request; body: unknown }];
    expect(request.url).toBe(`${api}/operations/sandbox.agentTrial.delete`);
    expect(request.headers.get('authorization')).toBe(`Bearer ${trial.apiToken}`);
    expect(request.headers.get('idempotency-key')).toMatch(/^[0-9a-f-]{36}$/u);
    expect(body).toEqual({ confirm: true });
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({
      removedProfile: 'sandbox',
      sandboxAccountId: 'acc-trial',
      ended: true,
      alreadyEnded: false,
      activeProfile: null
    });
    expect(JSON.parse(cli.files.get(storePath) ?? '')).toEqual({ version: 1, activeProfile: null, profiles: { default: live } });
  });

  it.each([401, 404])('forgets a trial the server answers %i for', async (status) => {
    const cli = harness(
      () => json({ error: { code: 'GONE', category: status === 401 ? 'UNAUTHENTICATED' : 'NOT_FOUND', message: 'Gone.' } }, status),
      { env: noEnvironmentToken, files: withTrial }
    );
    expect(await cli.run('sandbox', 'end')).toBe(0);
    expect(JSON.parse(cli.out[0] ?? '')).toMatchObject({ removedProfile: 'sandbox', alreadyEnded: true });
    expect(JSON.parse(cli.files.get(storePath) ?? '').profiles).toEqual({ default: live });
  });

  it('keeps the profile when ending fails for another reason', async () => {
    const cli = harness(() => json({ error: { code: 'BOOM', category: 'INTERNAL', message: 'Boom.' } }, 500), {
      env: noEnvironmentToken,
      files: withTrial
    });
    expect(await cli.run('sandbox', 'end', '--max-retries', '0')).not.toBe(0);
    expect(cli.files.get(storePath)).toBe(withTrial[storePath]);
  });

  it.each([
    [['sandbox', 'end', '--profile', 'default'], 'is not a sandbox trial'],
    [['sandbox', 'status', '--profile', 'default'], 'is not a sandbox trial'],
    [['sandbox', 'end', '--profile', 'nope'], 'There is no profile nope'],
    [['sandbox'], 'Use moreflow sandbox start, status or end'],
    [['sandbox', 'start', '--locale', 'fr'], '--locale must be de or en'],
    [['sandbox', 'status', '--locale', 'de'], '--locale applies to moreflow sandbox start only'],
    [['sandbox', 'end', '--base-url', api], '--base-url applies to moreflow sandbox start only'],
    [['sandbox', 'status', '--account', 'acc-1'], 'moreflow sandbox does not take --account'],
    [['sandbox', 'start', '--account', 'acc-1'], 'moreflow sandbox does not take --account'],
    [['call', 'x.y', '--locale', 'de'], 'does not take --locale']
  ])('refuses %j before any request', async (argv, message) => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: withTrial });
    expect(await cli.run(...argv)).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.files.get(storePath)).toBe(withTrial[storePath]);
    expect(cli.errorLine().error.message).toContain(message);
  });

  it('marks the trial profile in auth status and whoami', async () => {
    const cli = harness(() => json({ account: { name: 'Trial' } }), { env: noEnvironmentToken, files: withTrial });

    await cli.run('auth', 'status');
    const { profiles } = JSON.parse(cli.out[0] ?? '') as { profiles: Array<Record<string, unknown>> };
    expect(profiles[0]).not.toHaveProperty('sandbox');
    expect(profiles[1]).toMatchObject({ name: 'sandbox', kind: 'api_token', sandbox: { mode: 'sandbox', kind: 'agent_trial', disposable: true } });

    await cli.run('whoami');
    expect(JSON.parse(cli.out[1] ?? '')).toMatchObject({
      profile: 'sandbox',
      sandbox: { kind: 'agent_trial', expiresAt: sandbox.expiresAt, signupUrl: sandbox.signupUrl },
      caller: { account: { name: 'Trial' } }
    });
    await cli.run('whoami', '--profile', 'default');
    expect(JSON.parse(cli.out[2] ?? '')).not.toHaveProperty('sandbox');
  });
});
