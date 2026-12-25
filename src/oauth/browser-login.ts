import { createHash, randomBytes } from 'node:crypto';
import type { CliIo } from '../io.js';
import type { OAuthCredential } from '../profiles.js';
import {
  discoverAuthorizationServer,
  exchangeAuthorizationCode,
  OAuthError,
  registerClient,
} from './authorization-server.js';

/** How long the person has to sign in and consent in the browser. */
const authorizationTimeoutMs = 5 * 60_000;

function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

function timeout(): { expired: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new OAuthError('authorization_timeout', 'No authorization arrived within five minutes. Run the login again.')
        ),
      authorizationTimeoutMs
    );
  });
  return { expired, cancel: () => clearTimeout(timer) };
}

/**
 * Logs in through the browser: OAuth 2.1 authorization code with PKCE and a
 * loopback redirect. It asks for every scope the server offers, so the consent
 * page lets the person choose the business areas and how much the CLI may do
 * without asking; writes beyond that wait for their approval in Moreflow.
 */
export async function loginWithBrowser(
  io: CliIo,
  baseUrl: string,
  options: { cliVersion: string }
): Promise<OAuthCredential> {
  const server = await discoverAuthorizationServer(io, baseUrl);
  // One client per login: the server ends every refresh token of a client and user together
  // when it detects reuse, so two profiles must never share a client.
  const oauthClientId = await registerClient(io, server, options.cliVersion);
  const state = randomToken();
  const codeVerifier = randomToken();
  const listener = await io.listenForCallback(state);
  const deadline = timeout();
  try {
    const authorizationUrl = new URL(server.authorizationEndpoint);
    authorizationUrl.search = new URLSearchParams({
      response_type: 'code',
      client_id: oauthClientId,
      redirect_uri: listener.redirectUri,
      // offline_access is what makes the server issue a refresh token.
      scope: [...new Set([...server.scopes, 'offline_access'])].join(' '),
      resource: server.resource,
      state,
      code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    io.err({
      type: 'notice',
      code: 'OAUTH_AUTHORIZE',
      message: 'Open this URL in a browser, sign in to Moreflow and approve the connection.',
      url: authorizationUrl.toString(),
    });
    await io.openBrowser(authorizationUrl.toString());

    const callback = await Promise.race([listener.received, deadline.expired]);
    if (callback.get('state') !== state) {
      throw new OAuthError(
        'state_mismatch',
        'The authorization response does not belong to this login. Run the login again.'
      );
    }
    const issuer = callback.get('iss');
    if (issuer !== null && issuer !== server.issuer) {
      throw new OAuthError(
        'issuer_mismatch',
        `The authorization response came from ${issuer}, not from ${server.issuer}.`
      );
    }
    const error = callback.get('error');
    if (error !== null)
      throw new OAuthError(error, callback.get('error_description') ?? 'The authorization was refused.');
    const code = callback.get('code');
    if (code === null) throw new OAuthError('invalid_response', 'The authorization response carried no code.');

    const tokens = await exchangeAuthorizationCode(io, server, {
      oauthClientId,
      code,
      codeVerifier,
      redirectUri: listener.redirectUri,
    });
    return {
      grant: 'authorization_code',
      issuer: server.issuer,
      oauthClientId,
      tokenEndpoint: server.tokenEndpoint,
      ...(server.revocationEndpoint !== undefined ? { revocationEndpoint: server.revocationEndpoint } : {}),
      ...tokens,
    };
  } finally {
    deadline.cancel();
    await listener.close();
  }
}
