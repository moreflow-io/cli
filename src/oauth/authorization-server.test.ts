import { describe, expect, it } from 'vitest';
import type { CliIo } from '../io';
import { discoverAuthorizationServer, OAuthError, refreshTokens } from './authorization-server';

const api = 'https://api.moreflow.io';
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/** Only fetch and sleep are reachable from these requests; everything else fails loudly. */
function oauthIo(respond: (url: string, attempt: number) => Response) {
  const attempts = new Map<string, number>();
  const sleeps: number[] = [];
  const unused = () => {
    throw new Error('not used by OAuth requests');
  };
  const io: CliIo = {
    env: {},
    fetch: async (input) => {
      const url = String(input);
      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      return respond(url, attempt);
    },
    out: unused,
    err: unused,
    readStdin: unused,
    readFile: unused,
    writePrivateFile: unused,
    withFileLock: unused,
    openBrowser: unused,
    listenForCallback: unused,
    homeDir: '/home/tester',
    platform: 'linux',
    stdinIsTerminal: false,
    promptSecret: unused,
    now: () => 0,
    sleep: async (ms) => {
      sleeps.push(ms);
    }
  };
  return { io, attempts, sleeps };
}

const serverMetadata = {
  issuer: api,
  authorization_endpoint: `${api}/oauth2/authorize`,
  token_endpoint: `${api}/oauth2/token`,
  registration_endpoint: `${api}/oauth2/register`,
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none']
};

describe('OAuth transient retries', () => {
  it('retries a 503 discovery document, honouring Retry-After', async () => {
    const { io, attempts, sleeps } = oauthIo((url, attempt) => {
      if (url.endsWith('/oauth-protected-resource')) return json({ resource: `${api}/mcp`, authorization_servers: [api] });
      return attempt === 1 ? new Response('busy', { status: 503, headers: { 'retry-after': '2' } }) : json(serverMetadata);
    });
    await expect(discoverAuthorizationServer(io, api)).resolves.toMatchObject({ issuer: api });
    expect(attempts.get(`${api}/.well-known/oauth-authorization-server`)).toBe(2);
    expect(sleeps).toEqual([2000]);
  });

  it('retries a rate-limited token request with backoff, and gives up after three attempts', async () => {
    const input = { tokenEndpoint: `${api}/oauth2/token`, oauthClientId: 'cli', refreshToken: 'r1' };
    const recovering = oauthIo((_url, attempt) =>
      attempt === 1
        ? new Response('slow down', { status: 429 })
        : json({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600, token_type: 'Bearer' })
    );
    await expect(refreshTokens(recovering.io, input)).resolves.toMatchObject({ accessToken: 'a2' });
    expect(recovering.sleeps).toEqual([500]);

    const down = oauthIo(() => new Response('down', { status: 502 }));
    await expect(refreshTokens(down.io, input)).rejects.toBeInstanceOf(OAuthError);
    expect(down.attempts.get(input.tokenEndpoint)).toBe(3);
  });

  it('does not retry a definitive refusal', async () => {
    const refused = oauthIo(() => json({ error: 'invalid_grant' }, 400));
    await expect(
      refreshTokens(refused.io, { tokenEndpoint: `${api}/oauth2/token`, oauthClientId: 'cli', refreshToken: 'r1' })
    ).rejects.toMatchObject({ code: 'invalid_grant' });
    expect(refused.sleeps).toEqual([]);
  });
});
