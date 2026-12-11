// @vitest-environment node
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const binPath = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
  bin: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies: Record<string, string>;
};

type Received = { url: string | undefined; headers: IncomingMessage['headers']; body: string };

let server: Server;
let baseUrl: string;
const received: Received[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    request.on('end', () => {
      received.push({ url: request.url, headers: request.headers, body });
      const failing = request.url === '/operations/clients.get';
      response.writeHead(failing ? 404 : request.url === '/oauth2/register' ? 201 : 200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          failing
            ? { error: { code: 'NOT_FOUND', category: 'NOT_FOUND', message: 'No such client.', recovery: { operation: 'clients.list', args: {} } } }
            : (authorizationServerAnswer(request.url ?? '') ?? { items: [{ id: 'c1' }], nextCursor: null })
        )
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

let issuedTokens = 0;

/** The OAuth side of the test server: metadata, registration and a token endpoint that rotates on every request. */
function authorizationServerAnswer(path: string): Record<string, unknown> | undefined {
  if (path === '/.well-known/oauth-protected-resource') return { resource: `${baseUrl}/mcp`, authorization_servers: [baseUrl] };
  if (path === '/.well-known/oauth-authorization-server') {
    return {
      issuer: baseUrl,
      authorization_endpoint: `${baseUrl}/oauth2/authorize`,
      token_endpoint: `${baseUrl}/oauth2/token`,
      registration_endpoint: `${baseUrl}/oauth2/register`,
      revocation_endpoint: `${baseUrl}/oauth2/revoke`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['clients:read', 'offline_access']
    };
  }
  if (path === '/oauth2/register') return { client_id: 'distribution-client' };
  if (path === '/oauth2/token') {
    issuedTokens += 1;
    return { access_token: `mfo_oauth_issued${issuedTokens}`, refresh_token: `refresh${issuedTokens}`, expires_in: 3600, token_type: 'Bearer', scope: 'clients:read offline_access' };
  }
  return undefined;
}

function runBin(args: string[], stdin?: string, env: Record<string, string> = { MOREFLOW_API_TOKEN: 'fixture-token' }) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [binPath, ...args], {
      env: { PATH: process.env.PATH, MOREFLOW_API_BASE_URL: baseUrl, ...env }
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(stdin ?? '');
  });
}

const terminalStdin = "Object.defineProperty(process.stdin, 'isTTY', { value: true });";

describe('@moreflow/cli package distribution', () => {
  it('ships an executable binary under the moreflow command', () => {
    expect(manifest.bin).toEqual({ moreflow: './dist/bin.js' });
    expect(readFileSync(binPath, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(statSync(binPath).mode & 0o111).not.toBe(0);
  });

  it('bundles the @moreflow/api transport so the package has no runtime dependencies', () => {
    expect(manifest.dependencies ?? {}).toEqual({});
    expect(manifest.devDependencies['@moreflow/api']).toBe('workspace:*');
    const bundle = readFileSync(binPath, 'utf8');
    expect(bundle).toContain('The API base URL is not a URL'); // a message only @moreflow/api/transport owns
    const specifiers = [
      ...bundle.matchAll(/\bfrom\s*["']([^"']+)["']/g),
      ...bundle.matchAll(/\bimport\s*\(?\s*["']([^"']+)["']/g),
      ...bundle.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)
    ].map((match) => match[1]);
    expect(specifiers.length).toBeGreaterThan(0);
    expect(specifiers.filter((specifier) => !specifier?.startsWith('node:'))).toEqual([]);
  });

  it('reports the version of the installed package', async () => {
    expect(await runBin(['--version'])).toEqual({ code: 0, stdout: `${manifest.version}\n`, stderr: '' });
  });

  it('calls an operation over HTTP with input from stdin and prints the result on stdout', async () => {
    const result = await runBin(['call', 'clients.list', '-'], '{"limit":1}');

    expect(result).toEqual({ code: 0, stdout: '{"items":[{"id":"c1"}],"nextCursor":null}\n', stderr: '' });
    const request = received.at(-1);
    expect(request?.url).toBe('/operations/clients.list');
    expect(request?.headers.authorization).toBe('Bearer fixture-token');
    expect(request?.headers['user-agent']).toBe(`moreflow-cli/${manifest.version}`);
    expect(request?.body).toBe('{"limit":1}');
  });

  it('exits with the category code and a JSON failure on stderr', async () => {
    const result = await runBin(['call', 'clients.get', '{"id":"missing"}']);

    expect(result.code).toBe(5);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'NOT_FOUND' },
      operationId: 'clients.get',
      status: 404,
      next: 'moreflow call clients.list'
    });
  });

  it('saves a piped token in a file only its owner can read, then calls with that profile', async () => {
    const configHome = mkdtempSync(join(tmpdir(), 'moreflow-cli-profiles-'));
    try {
      const login = await runBin(['auth', 'login', '--with-token'], 'mfo_test_fixturetoken\n', { XDG_CONFIG_HOME: configHome });
      expect(login.stderr).toBe('');
      expect(login.code).toBe(0);
      expect(received.at(-1)?.url).toBe('/operations/operations.caller.get');

      const storePath = join(configHome, 'moreflow', 'config.json');
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
      expect(statSync(join(configHome, 'moreflow')).mode & 0o077).toBe(0);

      const status = await runBin(['auth', 'status'], undefined, { XDG_CONFIG_HOME: configHome });
      expect(JSON.parse(status.stdout)).toMatchObject({ activeProfile: 'default', profiles: [{ name: 'default', baseUrl }] });
      expect(status.stdout).not.toContain('fixturetoken');

      const call = await runBin(['call', 'clients.list'], undefined, { XDG_CONFIG_HOME: configHome });
      expect(call.code).toBe(0);
      expect(received.at(-1)?.headers.authorization).toBe('Bearer mfo_test_fixturetoken');
    } finally {
      rmSync(configHome, { recursive: true, force: true });
    }
  });

  it('logs in through a real loopback redirect, then refreshes once when parallel commands find the token expired', async () => {
    const configHome = mkdtempSync(join(tmpdir(), 'moreflow-cli-oauth-'));
    const env = { XDG_CONFIG_HOME: configHome };
    const storePath = join(configHome, 'moreflow', 'config.json');
    try {
      // The browser login runs at a terminal and opens the browser: the preload marks stdin as one, and a PATH
      // without a browser opener leaves the URL on stderr for this test to follow (--no-browser is the device login).
      const login = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(terminalStdin)}`, binPath, 'auth', 'login'], {
        env: { PATH: configHome, MOREFLOW_API_BASE_URL: baseUrl, ...env }
      });
      let stdout = '';
      login.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      const authorizationUrl = await new Promise<URL>((resolve, reject) => {
        let stderr = '';
        login.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
          const line = stderr.split('\n').find((candidate) => candidate.includes('OAUTH_AUTHORIZE'));
          if (line) resolve(new URL((JSON.parse(line) as { url: string }).url));
        });
        login.on('close', () => reject(new Error(`login ended before it asked for authorization: ${stderr}`)));
      });
      const redirectUri = authorizationUrl.searchParams.get('redirect_uri') as string;
      expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/u);

      // The browser comes back to the CLI's own listener with the code and the state it was given.
      const callback = await fetch(`${redirectUri}?code=distribution-code&state=${authorizationUrl.searchParams.get('state')}&iss=${encodeURIComponent(baseUrl)}`);
      expect(callback.status).toBe(200);
      expect(await callback.text()).toContain('You can close this tab');
      expect(await new Promise((resolve) => login.on('close', resolve))).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({ profile: 'default', baseUrl });
      expect(received.find((request) => request.url === '/oauth2/token')?.body).toContain('code=distribution-code');
      expect(statSync(storePath).mode & 0o777).toBe(0o600);

      // Expire the saved access token, then start several commands at once.
      const store = JSON.parse(readFileSync(storePath, 'utf8')) as { profiles: { default: { oauth: { expiresAt: number } } } };
      store.profiles.default.oauth.expiresAt = Date.now() - 1_000;
      writeFileSync(storePath, JSON.stringify(store), { mode: 0o600 });
      const refreshesBefore = issuedTokens;
      const calls = await Promise.all([1, 2, 3, 4].map(() => runBin(['call', 'clients.list'], undefined, env)));

      expect(calls.map((call) => call.code)).toEqual([0, 0, 0, 0]);
      expect(issuedTokens - refreshesBefore).toBe(1);
      const refreshed = JSON.parse(readFileSync(storePath, 'utf8')) as { profiles: { default: { oauth: { accessToken: string; refreshToken: string } } } };
      expect(refreshed.profiles.default.oauth.accessToken).toBe(`mfo_oauth_issued${issuedTokens}`);
      expect(refreshed.profiles.default.oauth.refreshToken).toBe(`refresh${issuedTokens}`);
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
      expect(received.slice(-8).filter((request) => request.url === '/operations/clients.list').every((request) => request.headers.authorization === `Bearer mfo_oauth_issued${issuedTokens}`)).toBe(true);
    } finally {
      rmSync(configHome, { recursive: true, force: true });
    }
  });
});
