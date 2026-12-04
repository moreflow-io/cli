// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { runCli } from './cli';
import type { CliIo } from './io';

type Responder = (request: Request, body: unknown) => Response | Promise<Response>;
/** What the person's browser does with the authorization URL: the query it sends back to the loopback listener. */
type Browser = (authorizationUrl: URL) => Record<string, string>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function harness(
  respond: Responder,
  setup: { env?: Record<string, string>; stdin?: string; files?: Record<string, string>; typedSecret?: string; browser?: Browser } = {}
) {
  const files = new Map(Object.entries(setup.files ?? {}));
  const out: string[] = [];
  const err: string[] = [];
  const requests: Array<{ request: Request; body: unknown }> = [];
  const opened: string[] = [];
  let deliverCallback: (query: URLSearchParams) => void = () => undefined;
  let listenerClosed = false;
  const io: CliIo = {
    env: { MOREFLOW_API_TOKEN: 'fixture-token', MOREFLOW_API_BASE_URL: 'http://localhost:4010', ...setup.env },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const text = await request.clone().text();
      const body: unknown = request.headers.get('content-type')?.includes('json')
        ? JSON.parse(text)
        : Object.fromEntries(new URLSearchParams(text));
      requests.push({ request, body });
      return respond(request, body);
    },
    out: (line) => out.push(line),
    err: (line) => {
      err.push(line);
      // The CLI announces the authorization URL on stderr; the person's browser follows it.
      const notice = JSON.parse(line) as { notice?: { code?: string }; url?: string };
      if (notice.notice?.code === 'OAUTH_AUTHORIZE' && notice.url && setup.browser) {
        deliverCallback(new URLSearchParams(setup.browser(new URL(notice.url))));
      }
    },
    readStdin: async () => setup.stdin ?? '',
    readFile: async (path) => {
      const content = files.get(path);
      if (content === undefined) throw new Error(`ENOENT: ${path}`);
      return content;
    },
    writePrivateFile: async (path, content) => void files.set(path, content),
    withFileLock: (_path, action) => action(),
    openBrowser: async (url) => void opened.push(url),
    listenForCallback: async () => ({
      redirectUri: 'http://127.0.0.1:50123/callback',
      received: new Promise<URLSearchParams>((resolve) => {
        deliverCallback = resolve;
      }),
      close: async () => {
        listenerClosed = true;
      }
    }),
    homeDir: '/home/tester',
    platform: 'linux',
    stdinIsTerminal: setup.typedSecret !== undefined,
    promptSecret: async () => setup.typedSecret ?? ''
  };
  return {
    files,
    opened,
    listenerClosed: () => listenerClosed,
    out,
    err,
    requests,
    run: (...argv: string[]) => runCli(argv, io, '1.2.3'),
    errorLine: () => JSON.parse(err.at(-1) ?? 'null') as Record<string, any>
  };
}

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
    expect(cli.errorLine()).toMatchObject({ error: { code: 'CLI_USAGE' }, next: 'moreflow call --help' });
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

  it('gives every page request of --all its own idempotency key', async () => {
    const cli = harness((_request, body) =>
      json({ items: [{ n: 1 }], nextCursor: (body as { cursor?: string }).cursor ? null : 'p2' })
    );
    await cli.run('call', 'clients.list', '--all');
    const keys = cli.requests.map(({ request }) => request.headers.get('idempotency-key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/u);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('stops --all at --max-items without fetching further pages', async () => {
    const cli = harness(() => json({ items: [{ n: 1 }, { n: 2 }], nextCursor: 'more' }));
    expect(await cli.run('call', 'clients.list', '--all', '--max-items', '3')).toBe(0);
    expect(cli.out).toEqual(['{"n":1}', '{"n":2}', '{"n":1}']);
    expect(cli.requests).toHaveLength(2);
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
    expect(cli.errorLine()).toMatchObject({ notice: { code: 'OPERATION_DEPRECATED' }, next: 'moreflow describe old.thing.get' });
  });
});

describe('failures', () => {
  const apiError = (error: Record<string, unknown>, status: number) => () => json({ error }, status);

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
    const page = { items: [{ id: 'invoices.send', name: 'Send invoice' }], nextCursor: null };
    const cli = harness(() => json(page));

    expect(await cli.run('find', 'send', 'invoice', '--module', 'invoices', '--limit', '10')).toBe(0);

    expect(cli.requests[0]?.request.url).toBe('http://localhost:4010/operations/operations.discovery.list');
    expect(cli.requests[0]?.body).toEqual({ query: 'send invoice', module: 'invoices', limit: 10 });
    expect(JSON.parse(cli.out[0] ?? '')).toEqual(page);
  });

  it('lists every module across pages', async () => {
    const cli = harness((_request, body) =>
      (body as { cursor?: string }).cursor
        ? json({ items: [{ id: 'deals' }], nextCursor: null })
        : json({ items: [{ id: 'clients' }], nextCursor: 'next' })
    );
    expect(await cli.run('modules')).toBe(0);
    expect(cli.out).toEqual(['{"modules":["clients","deals"]}']);
  });

  const contract = {
    id: 'clients.create',
    name: 'Create client',
    summary: 'Creates a client.',
    description: 'Creates one client in the account.',
    kind: 'mutation',
    stability: 'stable',
    module: 'clients',
    auth: { mode: 'integration_token', scopes: [] },
    agent: { effect: 'local_reversible_write', confirmation: 'policy', reversibility: 'reversible', category: 'crm', discoveryKeywords: ['lead'] },
    idempotency: { required: true, scope: 'tenant', replay: 'same_result' },
    bundle: { id: 'clients:write', module: 'clients', access: 'write' },
    requires: [],
    sideEffects: ['creates a client'],
    discovery: { summary: 'Creates a client.', level: 1, examples: [{ name: 'Minimal', input: { firstName: 'Ada' }, output: { id: 'c1' } }] },
    inputSchema: { type: 'object', properties: { firstName: { type: 'string' } } },
    outputSchema: { type: 'object', properties: { id: { type: 'string' } } },
    errors: [{ category: 'INVALID_ARGUMENT', code: 'VALIDATION_ERROR', when: 'The input is invalid.', recovery: { operation: 'operations.discovery.get', args: { id: 'clients.create' } } }],
    sharedSchemas: { operationFailure: {} }
  };

  it('describes an operation compactly: what a caller needs, without the output schema', async () => {
    const cli = harness(() => json(contract));

    expect(await cli.run('describe', 'clients.create')).toBe(0);

    expect(cli.requests[0]?.body).toEqual({ id: 'clients.create' });
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({
      id: 'clients.create',
      name: 'Create client',
      summary: 'Creates a client.',
      description: 'Creates one client in the account.',
      kind: 'mutation',
      stability: 'stable',
      effect: 'local_reversible_write',
      confirmation: 'policy',
      reversibility: 'reversible',
      idempotencyKeyRequired: true,
      bundle: { id: 'clients:write', module: 'clients', access: 'write' },
      requires: [],
      sideEffects: ['creates a client'],
      input: { type: 'object', properties: { firstName: { type: 'string' } } },
      examples: [{ name: 'Minimal', input: { firstName: 'Ada' } }],
      errors: [{ code: 'VALIDATION_ERROR', when: 'The input is invalid.', recovery: { operation: 'operations.discovery.get', args: { id: 'clients.create' } } }]
    });
  });

  it('returns the whole discovery document with --full and asks for relations with --related', async () => {
    const cli = harness(() => json(contract));
    expect(await cli.run('describe', 'clients.create', '--full', '--related')).toBe(0);
    expect(cli.requests[0]?.body).toEqual({ id: 'clients.create', level: 2 });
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
  const caller = { credential: { kind: 'api_token', label: 'CI' }, account: { name: 'Acme Coaching' } };
  const noEnvironmentToken = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' };
  const store = (activeProfile: string | null, profiles: Record<string, { baseUrl: string; token: string }>) =>
    JSON.stringify({ version: 1, activeProfile, profiles });

  it('verifies a piped token against the API, then saves it as the active profile', async () => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'mfo_live_abcdefghij\n' });

    expect(await cli.run('auth', 'login')).toBe(0);

    expect(cli.requests[0]?.request.url).toBe('https://api.moreflow.io/operations/operations.caller.get');
    expect(cli.requests[0]?.request.headers.get('authorization')).toBe('Bearer mfo_live_abcdefghij');
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({ profile: 'default', baseUrl: 'https://api.moreflow.io', caller });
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

    expect(await cli.run('auth', 'login', '--profile', 'dev', '--base-url', 'https://dev-api.moreflow.io/')).toBe(0);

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
    expect(await cli.run('auth', 'login')).toBe(3);
    expect(cli.files.has(storePath)).toBe(false);
  });

  it.each([
    ['a live token to another host', 'mfo_live_abcdefghij', 'https://dev-api.moreflow.io', 'sent only to https://api.moreflow.io'],
    ['a test token to production', 'mfo_test_abcdefghij', 'https://api.moreflow.io', 'does not work on https://api.moreflow.io'],
    ['no token', '   ', 'https://api.moreflow.io', 'No token was given']
  ])('refuses %s before any request', async (_name, token, baseUrl, message) => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: token });
    expect(await cli.run('auth', 'login', '--base-url', baseUrl)).toBe(2);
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
    await cli.run('auth', 'login');
    expect([...cli.files.keys()]).toEqual(['/xdg/moreflow/config.json']);
  });
});

describe('browser login', () => {
  const api = 'https://api.moreflow.io';
  const storePath = '/home/tester/.config/moreflow/config.json';
  const noEnvironmentToken = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' };
  const caller = { kind: 'oauth_grant', account: { name: 'Acme Coaching' }, oauthGrant: { connectionId: 'conn-1' } };
  const protectedResource = { resource: `${api}/mcp`, authorization_servers: [api] };
  const serverMetadata = {
    issuer: api,
    authorization_endpoint: `${api}/oauth2/authorize`,
    token_endpoint: `${api}/oauth2/token`,
    registration_endpoint: `${api}/oauth2/register`,
    revocation_endpoint: `${api}/oauth2/revoke`,
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
    scopes_supported: ['clients:read', 'clients:write', 'offline_access']
  };

  /** A minimal authorization server and API behind the CLI's fetch. */
  function server(overrides: { token?: (body: Record<string, string>) => Response; metadata?: Record<string, unknown> } = {}): Responder {
    let rotation = 0;
    return (request, body) => {
      const path = new URL(request.url).pathname;
      if (path === '/.well-known/oauth-protected-resource') return json(protectedResource);
      if (path === '/.well-known/oauth-authorization-server') return json({ ...serverMetadata, ...overrides.metadata });
      if (path === '/oauth2/register') return json({ client_id: 'cli-client-1' }, 201);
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

    expect(await cli.run('auth', 'login', '--oauth')).toBe(0);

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
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({ profile: 'default', baseUrl: api, caller });
    expect((JSON.parse(cli.files.get(storePath) ?? '') as { profiles: Record<string, unknown> }).profiles.default).toMatchObject({
      baseUrl: api,
      oauth: { issuer: api, oauthClientId: 'cli-client-1', accessToken: 'mfo_oauth_access1', refreshToken: 'refresh1' }
    });
    expect(cli.listenerClosed()).toBe(true);
    expect(cli.out.join('\n')).not.toContain('mfo_oauth_access1');
  });

  it('prints the URL without opening a browser with --no-browser', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, browser: approve });
    expect(await cli.run('auth', 'login', '--oauth', '--no-browser')).toBe(0);
    expect(cli.opened).toEqual([]);
    expect(JSON.parse(cli.err[0] ?? '')).toMatchObject({ notice: { code: 'OAUTH_AUTHORIZE' }, url: expect.stringContaining('/oauth2/authorize?') });
  });

  it.each([
    ['a response for another login', () => ({ code: 'c', state: 'someone-elses-state', iss: api }), 'OAUTH_STATE_MISMATCH'],
    ['a response from another issuer', (url: URL) => ({ code: 'c', state: url.searchParams.get('state') ?? '', iss: 'https://evil.example' }), 'OAUTH_ISSUER_MISMATCH'],
    ['a refused consent', (url: URL) => ({ error: 'access_denied', error_description: 'The user denied the request.', state: url.searchParams.get('state') ?? '' }), 'OAUTH_ACCESS_DENIED']
  ] as Array<[string, Browser, string]>)('saves nothing after %s', async (_name, browser, code) => {
    const cli = harness(server(), { env: noEnvironmentToken, browser });
    expect(await cli.run('auth', 'login', '--oauth')).toBe(3);
    expect(cli.errorLine().error.code).toBe(code);
    expect(requestTo(cli, '/oauth2/token')).toEqual([]);
    expect(cli.files.has(storePath)).toBe(false);
    expect(cli.listenerClosed()).toBe(true);
  });

  it('refuses a server whose login is not the API itself or lacks PKCE', async () => {
    const foreign = harness(server({ metadata: { token_endpoint: 'https://evil.example/token' } }), { env: noEnvironmentToken, browser: approve });
    expect(await foreign.run('auth', 'login', '--oauth')).toBe(3);
    expect(foreign.errorLine().error.message).toContain('is not on the issuer');
    const noPkce = harness(server({ metadata: { code_challenge_methods_supported: ['plain'] } }), { env: noEnvironmentToken, browser: approve });
    expect(await noPkce.run('auth', 'login', '--oauth')).toBe(3);
    expect(requestTo(noPkce, '/oauth2/register')).toEqual([]);
  });

  it('calls with the saved access token while it is fresh', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(Date.now() + 30 * 60_000) } });
    expect(await cli.run('call', 'clients.list')).toBe(0);
    expect(requestTo(cli, '/oauth2/token')).toEqual([]);
    expect(requestTo(cli, '/operations/clients.list')[0]?.request.headers.get('authorization')).toBe('Bearer mfo_oauth_saved');
  });

  it('rotates an expiring login before the call and saves both new tokens', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(Date.now() + 5_000) } });

    expect(await cli.run('call', 'clients.list')).toBe(0);

    expect(requestTo(cli, '/oauth2/token')[0]?.body).toEqual({ grant_type: 'refresh_token', client_id: 'cli-client-1', refresh_token: 'refresh-saved' });
    expect(requestTo(cli, '/operations/clients.list')[0]?.request.headers.get('authorization')).toBe('Bearer mfo_oauth_access1');
    const saved = JSON.parse(cli.files.get(storePath) ?? '') as { profiles: { default: { oauth: Record<string, unknown> } } };
    expect(saved.profiles.default.oauth).toMatchObject({ accessToken: 'mfo_oauth_access1', refreshToken: 'refresh1', oauthClientId: 'cli-client-1' });
    expect(saved.profiles.default.oauth.expiresAt as number).toBeGreaterThan(Date.now() + 50 * 60_000);
  });

  it('asks for a new login when the refresh token is no longer accepted, without calling the API', async () => {
    const cli = harness(
      server({ token: () => json({ error: 'invalid_grant', error_description: 'invalid refresh token' }, 400) }),
      { env: noEnvironmentToken, files: { [storePath]: savedLogin(Date.now() - 1_000) } }
    );
    expect(await cli.run('call', 'clients.list')).toBe(3);
    expect(cli.errorLine().error).toEqual({
      code: 'OAUTH_LOGIN_REQUIRED',
      message: 'The login of profile default has expired or was revoked. Run moreflow auth login --oauth --profile default.'
    });
    expect(requestTo(cli, '/operations/clients.list')).toEqual([]);
  });

  it('never sends a browser login to another API', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(Date.now() + 30 * 60_000) } });
    expect(await cli.run('call', 'clients.list', '--base-url', 'https://dev-api.moreflow.io')).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.errorLine().error.message).toContain('is a browser login at https://api.moreflow.io');
  });

  it('ends the grant on the server at logout and lists the login without tokens', async () => {
    const cli = harness(server(), { env: noEnvironmentToken, files: { [storePath]: savedLogin(Date.now() + 30 * 60_000) } });

    expect(await cli.run('auth', 'status')).toBe(0);
    expect(JSON.parse(cli.out[0] ?? '').profiles).toEqual([{ name: 'default', baseUrl: api, kind: 'browser_login' }]);
    expect(cli.out[0]).not.toContain('refresh-saved');

    expect(await cli.run('auth', 'logout')).toBe(0);
    expect(requestTo(cli, '/oauth2/revoke')[0]?.body).toEqual({ token: 'refresh-saved', token_type_hint: 'refresh_token', client_id: 'cli-client-1' });
    expect(JSON.parse(cli.out[1] ?? '')).toEqual({ removedProfile: 'default', revoked: true });
    expect(JSON.parse(cli.files.get(storePath) ?? '')).toEqual({ version: 1, activeProfile: null, profiles: {} });
  });

  it.each([
    [['auth', 'status', '--oauth'], '--oauth and --no-browser apply to moreflow auth login only'],
    [['auth', 'login', '--no-browser'], '--no-browser applies only with --oauth'],
    [['call', 'clients.list', '--oauth'], 'moreflow call does not take --oauth']
  ])('refuses %j as a usage error', async (argv, message) => {
    const cli = harness(server(), { env: noEnvironmentToken });
    expect(await cli.run(...argv)).toBe(2);
    expect(cli.errorLine().error.message).toContain(message);
  });
});
