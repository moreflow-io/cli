/** The in-memory CLI harness shared by the CLI command tests: a fake fetch, files, terminal, clock, and browser. */
import { runCli } from './cli';
import type { CliIo } from './io';
import { formatStderrEvent } from './stderr-events';

export type Responder = (request: Request, body: unknown) => Response | Promise<Response>;
/** What the person's browser does with the authorization URL: the query it sends back to the loopback listener. */
export type Browser = (authorizationUrl: URL) => Record<string, string>;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

/** The harness clock's starting time; `setClock` moves it. */
export const harnessStart = Date.parse('2026-12-06T09:00:00.000Z');

export function harness(
  respond: Responder,
  setup: {
    env?: Record<string, string>;
    stdin?: string;
    files?: Record<string, string>;
    typedSecret?: string;
    browser?: Browser;
    terminal?: boolean;
  } = {}
) {
  const files = new Map(Object.entries(setup.files ?? {}));
  const out: string[] = [];
  const err: string[] = [];
  const requests: Array<{ request: Request; body: unknown }> = [];
  const opened: string[] = [];
  const sleeps: number[] = [];
  let deliverCallback: (query: URLSearchParams) => void = () => undefined;
  let listenerClosed = false;
  let clock = harnessStart;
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
    err: (event) => {
      err.push(formatStderrEvent(event));
      // The CLI announces the authorization URL on stderr; the person's browser follows it.
      if (event.type === 'notice' && event.code === 'OAUTH_AUTHORIZE' && typeof event.url === 'string' && setup.browser) {
        deliverCallback(new URLSearchParams(setup.browser(new URL(event.url))));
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
    // A typed secret or a person's browser implies an interactive terminal.
    stdinIsTerminal: setup.terminal ?? (setup.typedSecret !== undefined || setup.browser !== undefined),
    promptSecret: async () => setup.typedSecret ?? '',
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    }
  };
  return {
    io,
    files,
    opened,
    sleeps,
    listenerClosed: () => listenerClosed,
    setClock: (ms: number) => {
      clock = ms;
    },
    out,
    err,
    requests,
    run: (...argv: string[]) => runCli(argv, io, '1.2.3'),
    // biome-ignore lint/suspicious/noExplicitAny: test-only untyped JSON response helper
    errorLine: () => JSON.parse(err.at(-1) ?? 'null') as Record<string, any>
  };
}
