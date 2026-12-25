import type { CliIo } from '../io.js';
import { type OAuthCredential, type Profile, updateProfiles } from '../profiles.js';
import { OAuthError, refreshTokens } from './authorization-server.js';

/** Refresh this long before the access token expires, so a call never starts with a token about to lapse. */
const refreshMarginMs = 60_000;

function isFresh(io: CliIo, credential: OAuthCredential): boolean {
  return credential.expiresAt - io.now() > refreshMarginMs;
}

function oauthOf(profile: Profile | undefined): OAuthCredential | undefined {
  return profile !== undefined && 'oauth' in profile ? profile.oauth : undefined;
}

/**
 * A token provider for a long-running command (such as `call --all`): it
 * resolves the access token now, so a login problem surfaces before the first
 * request, then returns the held token without disk I/O while it is fresh and
 * refreshes under the lock only once it nears expiry.
 */
export async function createOAuthTokenProvider(
  io: CliIo,
  profileName: string,
  credential: OAuthCredential
): Promise<() => Promise<string>> {
  let current = await freshCredential(io, profileName, credential);
  return async () => {
    if (!isFresh(io, current)) current = await freshCredential(io, profileName, current);
    return current.accessToken;
  };
}

/**
 * The credential of an OAuth profile, refreshed when it is about to expire.
 * The server rotates the refresh token on every use and ends the whole login
 * when an old one comes back late, so the refresh runs under the profile
 * store's lock and re-reads the store first: a parallel command that already
 * refreshed is used, never raced.
 */
async function freshCredential(io: CliIo, profileName: string, credential: OAuthCredential): Promise<OAuthCredential> {
  if (isFresh(io, credential)) return credential;
  let fresh = credential;
  await updateProfiles(io, async (store) => {
    const profile = store.profiles[profileName];
    const current = oauthOf(profile);
    if (profile === undefined || current === undefined) {
      throw new OAuthError(
        'login_required',
        `Profile ${profileName} is no longer logged in. Run moreflow auth login --profile ${profileName}.`
      );
    }
    if (isFresh(io, current)) {
      fresh = current;
      return store;
    }
    let tokens: Awaited<ReturnType<typeof refreshTokens>>;
    try {
      // A lost response leaves the rotation done on the server. Asking again at once with the same
      // refresh token replays that rotation; asking later would look like reuse and end the login.
      tokens = await refreshTokens(io, current).catch((error: unknown) => {
        if (error instanceof OAuthError && error.code === 'network_error') return refreshTokens(io, current);
        throw error;
      });
    } catch (error) {
      if (error instanceof OAuthError && error.code === 'invalid_grant') {
        throw new OAuthError(
          'login_required',
          `The login of profile ${profileName} has expired or was revoked. Run moreflow auth login --profile ${profileName}.`
        );
      }
      throw error;
    }
    fresh = { ...current, ...tokens };
    return { ...store, profiles: { ...store.profiles, [profileName]: { ...profile, oauth: fresh } } };
  });
  return fresh;
}
