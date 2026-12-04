import type { CliIo } from './io.js';
import { oauthAccessToken } from './oauth/session.js';
import { checkedProfileName, loadProfiles } from './profiles.js';
import { CliUsageError } from './usage-error.js';

export const productionApiBaseUrl = 'https://api.moreflow.io';

/** Where a call goes, with which token, and where both came from. */
export type Connection = {
  baseUrl: string;
  token: string | undefined;
  /** The profile the token came from; undefined for the environment variable or no token. */
  profile: string | undefined;
  tokenSource: 'environment' | 'profile' | 'oauth_profile' | 'none';
};

export type ConnectionOptions = {
  /** `--profile` */
  profile: string | undefined;
  /** `--base-url` */
  baseUrl: string | undefined;
};

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost');
}

/** A base URL a credential may be sent to: TLS, or a loopback runtime. */
export function checkedBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliUsageError(`The API base URL is not a URL: ${value}`);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new CliUsageError(`The API base URL must use https (plain http is accepted for localhost only): ${value}`);
  }
  return value.trim().replace(/\/+$/u, '');
}

/**
 * A Moreflow API token names its environment (`mfo_live_…` or `mfo_test_…`).
 * A live token goes only to the production API and a test token never does, so
 * a token cannot be sent to a host of the other environment by mistake.
 */
function checkTokenEnvironment(token: string, baseUrl: string) {
  const environment = /^mfo_(live|test)_/u.exec(token)?.[1];
  if (environment === undefined) return;
  const production = baseUrl === productionApiBaseUrl;
  if (environment === 'live' && !production) {
    throw new CliUsageError(`A live API token (mfo_live_…) is sent only to ${productionApiBaseUrl}, not to ${baseUrl}.`);
  }
  if (environment === 'test' && production) {
    throw new CliUsageError(
      `A test API token (mfo_test_…) does not work on ${productionApiBaseUrl}. Set --base-url or MOREFLOW_API_BASE_URL to its environment.`
    );
  }
}

/** A connection that is safe to use: the base URL is checked and matches the token's environment. */
export function checkedConnection(connection: Connection): Connection {
  const baseUrl = checkedBaseUrl(connection.baseUrl);
  if (connection.token !== undefined) checkTokenEnvironment(connection.token, baseUrl);
  return { ...connection, baseUrl };
}

/**
 * Resolves the token and base URL of one command. Token: `--profile`, then
 * `MOREFLOW_API_TOKEN`, then `MOREFLOW_PROFILE`, then the active profile.
 * Base URL: `--base-url`, then `MOREFLOW_API_BASE_URL`, then the profile's,
 * then production. A browser login is bound to the API that issued it.
 */
export async function resolveConnection(io: CliIo, options: ConnectionOptions): Promise<Connection> {
  const environmentToken = io.env.MOREFLOW_API_TOKEN?.trim() || undefined;
  const explicitBaseUrl = options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || undefined);
  if (options.profile === undefined && environmentToken !== undefined) {
    return checkedConnection({
      baseUrl: explicitBaseUrl ?? productionApiBaseUrl,
      token: environmentToken,
      profile: undefined,
      tokenSource: 'environment'
    });
  }
  const store = await loadProfiles(io);
  const requested = options.profile ?? (io.env.MOREFLOW_PROFILE?.trim() || undefined);
  const name = requested !== undefined ? checkedProfileName(requested) : store.activeProfile;
  const profile = name !== undefined ? store.profiles[name] : undefined;
  if (requested !== undefined && profile === undefined) {
    throw new CliUsageError(`There is no profile ${requested}. Run moreflow auth status to list the profiles.`, 'moreflow auth --help');
  }
  if (name === undefined || profile === undefined) {
    return checkedConnection({ baseUrl: explicitBaseUrl ?? productionApiBaseUrl, token: undefined, profile: undefined, tokenSource: 'none' });
  }
  if ('oauth' in profile) {
    const baseUrl = checkedBaseUrl(profile.baseUrl);
    if (explicitBaseUrl !== undefined && checkedBaseUrl(explicitBaseUrl) !== baseUrl) {
      throw new CliUsageError(
        `Profile ${name} is a browser login at ${baseUrl}; its tokens are not sent to ${explicitBaseUrl}. Log in to that API with its own profile.`,
        'moreflow auth --help'
      );
    }
    return { baseUrl, token: await oauthAccessToken(io, name, profile.oauth), profile: name, tokenSource: 'oauth_profile' };
  }
  return checkedConnection({
    baseUrl: explicitBaseUrl ?? profile.baseUrl,
    token: profile.token,
    profile: name,
    tokenSource: 'profile'
  });
}
