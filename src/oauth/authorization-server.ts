import type { CliIo } from '../io.js';

const requestTimeoutMs = 15_000;

/** A failure of the OAuth protocol itself: the server's `error` code and what it said. */
export class OAuthError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;
  }
}

export const deviceCodeGrantType = 'urn:ietf:params:oauth:grant-type:device_code';

/** What the CLI reads from the API's OAuth metadata before it logs in. */
export type AuthorizationServer = {
  issuer: string;
  authorizationEndpoint: string;
  deviceAuthorizationEndpoint: string | undefined;
  tokenEndpoint: string;
  registrationEndpoint: string;
  revocationEndpoint: string | undefined;
  grantTypesSupported: string[];
  /** Every scope the server offers, `offline_access` included. */
  scopes: string[];
  /** The protected resource the tokens are bound to. */
  resource: string;
};

export type DeviceAuthorization = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | undefined;
  expiresIn: number;
  interval: number;
};

export type TokenSet = {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds at which the access token stops working. */
  expiresAt: number;
  scope: string;
};

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringOf(record: Json, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function stringsOf(record: Json, key: string): string[] {
  const value = record[key];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

async function readJson(response: Response): Promise<Json> {
  const body: unknown = await response.json().catch(() => undefined);
  return isRecord(body) ? body : {};
}

async function request(io: CliIo, url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await io.fetch(url, { ...init, signal: AbortSignal.timeout(requestTimeoutMs) });
  } catch (cause) {
    throw new OAuthError(
      'network_error',
      `Could not reach ${url}: ${cause instanceof Error ? cause.message : String(cause)}`
    );
  }
}

/** Statuses that mean the server did not process the request: rate limited or briefly unavailable. */
const transientStatuses: ReadonlySet<number> = new Set([429, 502, 503, 504]);
const transientAttempts = 3;
const transientBaseDelayMs = 500;
const transientMaxDelayMs = 10_000;

/** Seconds from a delta-seconds `Retry-After`; anything else falls back to the backoff. */
function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get('retry-after')?.trim();
  return header && /^\d+$/u.test(header) ? Number(header) * 1000 : undefined;
}

/**
 * `request` that sends again after a 429/502/503/504, honouring `Retry-After`. Only for discovery
 * and token requests: the server refused them before acting, so the retry cannot act twice.
 */
async function requestRetryingTransient(io: CliIo, url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await request(io, url, init);
    if (!transientStatuses.has(response.status) || attempt >= transientAttempts - 1) return response;
    await response.body?.cancel();
    await io.sleep(Math.min(retryAfterMs(response) ?? transientBaseDelayMs * 2 ** attempt, transientMaxDelayMs));
  }
}

async function metadata(io: CliIo, url: string): Promise<Json> {
  const response = await requestRetryingTransient(io, url, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new OAuthError('discovery_failed', `${url} answered HTTP ${response.status}.`);
  return readJson(response);
}

function required(record: Json, key: string, document: string): string {
  const value = stringOf(record, key);
  if (value === undefined) throw new OAuthError('discovery_failed', `${document} has no ${key}.`);
  return value;
}

/**
 * A safe OAuth authorization endpoint path: RFC 3986 pchar segments without shell
 * metacharacters (`&`, `|`, `^`, `<`, `>`, backtick, or `%` outside `%XX`).
 */
const safeEndpointPath = /^(?:\/(?:[A-Za-z0-9\-._~!$'()*+,;=:@]|%[0-9A-Fa-f]{2})*)+$/u;

/** An endpoint the metadata names must live on the issuer: the browser and the tokens go there. */
function onIssuer(endpoint: string, issuer: string): string {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new OAuthError('discovery_failed', `The OAuth endpoint ${endpoint} is not a valid URL.`);
  }
  if (parsed.origin !== new URL(issuer).origin) {
    throw new OAuthError('discovery_failed', `The OAuth endpoint ${endpoint} is not on the issuer ${issuer}.`);
  }
  return endpoint;
}

/**
 * Authorization endpoints are handed to the OS browser opener with an OAuth query appended,
 * so reject any pre-existing query/fragment or non-pchar / shell-metacharacter path.
 */
function safeAuthorizationEndpoint(endpoint: string, issuer: string): string {
  onIssuer(endpoint, issuer);
  const parsed = new URL(endpoint);
  if (parsed.username !== '' || parsed.password !== '') {
    throw new OAuthError('discovery_failed', `The authorization endpoint ${endpoint} must not include credentials.`);
  }
  if (parsed.search !== '' || endpoint.includes('?')) {
    throw new OAuthError('discovery_failed', `The authorization endpoint ${endpoint} must not include a query.`);
  }
  if (parsed.hash !== '' || endpoint.includes('#')) {
    throw new OAuthError('discovery_failed', `The authorization endpoint ${endpoint} must not include a fragment.`);
  }
  const schemeEnd = endpoint.indexOf('://');
  const pathStart = schemeEnd === -1 ? -1 : endpoint.indexOf('/', schemeEnd + 3);
  const rawPath = pathStart === -1 ? '/' : endpoint.slice(pathStart);
  if (!safeEndpointPath.test(rawPath) || !safeEndpointPath.test(parsed.pathname)) {
    throw new OAuthError(
      'discovery_failed',
      `The authorization endpoint ${endpoint} contains disallowed characters in its path.`
    );
  }
  return endpoint;
}

/**
 * Reads the API's protected-resource and authorization-server metadata. The
 * issuer must be the API itself and must support what a public native client
 * needs: PKCE with S256, no client secret, and dynamic registration.
 */
export async function discoverAuthorizationServer(io: CliIo, baseUrl: string): Promise<AuthorizationServer> {
  const resourceDocument = `${baseUrl}/.well-known/oauth-protected-resource`;
  const protectedResource = await metadata(io, resourceDocument);
  const resource = required(protectedResource, 'resource', resourceDocument);
  const issuer = stringsOf(protectedResource, 'authorization_servers')[0];
  if (issuer === undefined)
    throw new OAuthError('discovery_failed', `${resourceDocument} names no authorization server.`);
  if (new URL(issuer).origin !== new URL(baseUrl).origin) {
    throw new OAuthError('discovery_failed', `${baseUrl} delegates login to ${issuer}, which is not the API itself.`);
  }
  const serverDocument = `${issuer.replace(/\/+$/u, '')}/.well-known/oauth-authorization-server`;
  const server = await metadata(io, serverDocument);
  if (required(server, 'issuer', serverDocument) !== issuer) {
    throw new OAuthError('discovery_failed', `${serverDocument} names a different issuer than ${issuer}.`);
  }
  if (!stringsOf(server, 'code_challenge_methods_supported').includes('S256')) {
    throw new OAuthError('discovery_failed', `${issuer} does not support PKCE with S256.`);
  }
  if (!stringsOf(server, 'token_endpoint_auth_methods_supported').includes('none')) {
    throw new OAuthError('discovery_failed', `${issuer} does not accept public clients.`);
  }
  const revocationEndpoint = stringOf(server, 'revocation_endpoint');
  const deviceAuthorizationEndpoint = stringOf(server, 'device_authorization_endpoint');
  return {
    issuer,
    authorizationEndpoint: safeAuthorizationEndpoint(
      required(server, 'authorization_endpoint', serverDocument),
      issuer
    ),
    deviceAuthorizationEndpoint:
      deviceAuthorizationEndpoint !== undefined ? onIssuer(deviceAuthorizationEndpoint, issuer) : undefined,
    tokenEndpoint: onIssuer(required(server, 'token_endpoint', serverDocument), issuer),
    registrationEndpoint: onIssuer(required(server, 'registration_endpoint', serverDocument), issuer),
    revocationEndpoint: revocationEndpoint !== undefined ? onIssuer(revocationEndpoint, issuer) : undefined,
    grantTypesSupported: stringsOf(server, 'grant_types_supported'),
    scopes: stringsOf(server, 'scopes_supported'),
    resource,
  };
}

/**
 * Registers the CLI as a public native client. The redirect URI carries no
 * port: the server lets only the port of a loopback redirect vary, so each
 * login can listen on a port the operating system picks.
 */
export async function registerClient(io: CliIo, server: AuthorizationServer, cliVersion: string): Promise<string> {
  const response = await request(io, server.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Moreflow CLI',
      software_id: '@moreflow/cli',
      software_version: cliVersion,
      redirect_uris: ['http://127.0.0.1/callback'],
      // Without it the server registers a confidential client and expects a secret.
      token_endpoint_auth_method: 'none',
      application_type: 'native',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  const body = await readJson(response);
  const oauthClientId = stringOf(body, 'client_id');
  if (!response.ok || oauthClientId === undefined) {
    throw new OAuthError(
      stringOf(body, 'error') ?? 'registration_failed',
      stringOf(body, 'error_description') ?? `Client registration answered HTTP ${response.status}.`
    );
  }
  return oauthClientId;
}

/**
 * Registers the CLI as a public native client for the RFC 8628 device
 * authorization grant: no loopback listener and no redirect URIs.
 */
export async function registerDeviceClient(
  io: CliIo,
  server: AuthorizationServer,
  cliVersion: string
): Promise<string> {
  const response = await request(io, server.registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'Moreflow CLI',
      software_id: '@moreflow/cli',
      software_version: cliVersion,
      token_endpoint_auth_method: 'none',
      application_type: 'native',
      grant_types: [deviceCodeGrantType, 'refresh_token'],
    }),
  });
  const body = await readJson(response);
  const oauthClientId = stringOf(body, 'client_id');
  if (!response.ok || oauthClientId === undefined) {
    throw new OAuthError(
      stringOf(body, 'error') ?? 'registration_failed',
      stringOf(body, 'error_description') ?? `Client registration answered HTTP ${response.status}.`
    );
  }
  return oauthClientId;
}

export async function requestDeviceAuthorization(
  io: CliIo,
  server: AuthorizationServer,
  input: { oauthClientId: string; scope: string }
): Promise<DeviceAuthorization> {
  if (server.deviceAuthorizationEndpoint === undefined) {
    throw new OAuthError(
      'unsupported_grant_type',
      `${server.issuer} does not advertise a device authorization endpoint.`
    );
  }
  const response = await request(io, server.deviceAuthorizationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      client_id: input.oauthClientId,
      scope: input.scope,
      resource: server.resource,
    }).toString(),
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new OAuthError(
      stringOf(body, 'error') ?? 'device_authorization_failed',
      stringOf(body, 'error_description') ?? `The device authorization endpoint answered HTTP ${response.status}.`
    );
  }
  const deviceCode = stringOf(body, 'device_code');
  const userCode = stringOf(body, 'user_code');
  const verificationUri = stringOf(body, 'verification_uri');
  const expiresIn = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : undefined;
  const interval = typeof body.interval === 'number' && body.interval > 0 ? body.interval : 5;
  if (deviceCode === undefined || userCode === undefined || verificationUri === undefined || expiresIn === undefined) {
    throw new OAuthError(
      'device_authorization_failed',
      'The device authorization endpoint returned an incomplete response.'
    );
  }
  const verificationUriComplete = stringOf(body, 'verification_uri_complete');
  return {
    deviceCode,
    userCode,
    verificationUri: browserUrl(verificationUri, 'verification_uri'),
    verificationUriComplete:
      verificationUriComplete !== undefined
        ? browserUrl(verificationUriComplete, 'verification_uri_complete')
        : undefined,
    expiresIn,
    interval,
  };
}

/** A URL the person opens in a browser: only http: or https:, never a script or file URL. */
function browserUrl(value: string, field: string): string {
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new OAuthError(
      'device_authorization_failed',
      `The device authorization endpoint returned a ${field} that is not a URL.`
    );
  }
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new OAuthError(
      'device_authorization_failed',
      `The device authorization endpoint returned a ${field} that is not an http(s) URL.`
    );
  }
  return value;
}

export function pollDeviceToken(
  io: CliIo,
  server: AuthorizationServer,
  input: { oauthClientId: string; deviceCode: string }
): Promise<TokenSet> {
  return tokenRequest(io, server.tokenEndpoint, {
    grant_type: deviceCodeGrantType,
    client_id: input.oauthClientId,
    device_code: input.deviceCode,
  });
}

async function tokenRequest(io: CliIo, tokenEndpoint: string, parameters: Record<string, string>): Promise<TokenSet> {
  const response = await requestRetryingTransient(io, tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(parameters).toString(),
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new OAuthError(
      stringOf(body, 'error') ?? 'token_request_failed',
      stringOf(body, 'error_description') ?? `The token endpoint answered HTTP ${response.status}.`
    );
  }
  const accessToken = stringOf(body, 'access_token');
  const refreshToken = stringOf(body, 'refresh_token');
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : undefined;
  if (accessToken === undefined || refreshToken === undefined || expiresIn === undefined) {
    throw new OAuthError(
      'token_request_failed',
      'The token endpoint did not return an access token with a lifetime and a refresh token; the grant needs offline_access.'
    );
  }
  return { accessToken, refreshToken, expiresAt: io.now() + expiresIn * 1000, scope: stringOf(body, 'scope') ?? '' };
}

export function exchangeAuthorizationCode(
  io: CliIo,
  server: AuthorizationServer,
  input: { oauthClientId: string; code: string; codeVerifier: string; redirectUri: string }
): Promise<TokenSet> {
  return tokenRequest(io, server.tokenEndpoint, {
    grant_type: 'authorization_code',
    client_id: input.oauthClientId,
    code: input.code,
    code_verifier: input.codeVerifier,
    // Must be the exact URI of the authorization request, port included.
    redirect_uri: input.redirectUri,
  });
}

/**
 * Rotates the refresh token. It sends no scope and no resource, every time,
 * so a retry inside the server's replay window gets the same answer.
 */
export function refreshTokens(
  io: CliIo,
  input: { tokenEndpoint: string; oauthClientId: string; refreshToken: string }
): Promise<TokenSet> {
  return tokenRequest(io, input.tokenEndpoint, {
    grant_type: 'refresh_token',
    client_id: input.oauthClientId,
    refresh_token: input.refreshToken,
  });
}

/** Ends the grant on the server; revoking the refresh token also ends its access tokens. */
export async function revokeRefreshToken(
  io: CliIo,
  input: { revocationEndpoint: string; oauthClientId: string; refreshToken: string }
): Promise<boolean> {
  const response = await request(io, input.revocationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: input.refreshToken,
      token_type_hint: 'refresh_token',
      client_id: input.oauthClientId,
    }).toString(),
  });
  return response.ok;
}
