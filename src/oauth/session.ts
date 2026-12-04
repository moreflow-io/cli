import type { CliIo } from '../io.js';
import { type OAuthCredential, type Profile, updateProfiles } from '../profiles.js';
import { OAuthError, refreshTokens } from './authorization-server.js';

/** Refresh this long before the access token expires, so a call never starts with a token about to lapse. */
const refreshMarginMs = 60_000;

function isFresh(credential: OAuthCredential): boolean {
  return credential.expiresAt - Date.now() > refreshMarginMs;
}

function oauthOf(profile: Profile | undefined): OAuthCredential | undefined {
  return profile !== undefined && 'oauth' in profile ? profile.oauth : undefined;
}

/**
 * The access token of an OAuth profile, refreshed when it is about to expire.
 * The server rotates the refresh token on every use and ends the whole login
 * when an old one comes back late, so the refresh runs under the profile
 * store's lock and re-reads the store first: a parallel command that already
 * refreshed is used, never raced.
 */
export async function oauthAccessToken(io: CliIo, profileName: string, credential: OAuthCredential): Promise<string> {
  if (isFresh(credential)) return credential.accessToken;
  let accessToken = credential.accessToken;
  await updateProfiles(io, async (store) => {
    const profile = store.profiles[profileName];
    const current = oauthOf(profile);
    if (profile === undefined || current === undefined) {
      throw new OAuthError('login_required', `Profile ${profileName} is no longer logged in. Run moreflow auth login --oauth --profile ${profileName}.`);
    }
    if (isFresh(current)) {
      accessToken = current.accessToken;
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
          `The login of profile ${profileName} has expired or was revoked. Run moreflow auth login --oauth --profile ${profileName}.`
        );
      }
      throw error;
    }
    accessToken = tokens.accessToken;
    return {
      ...store,
      profiles: { ...store.profiles, [profileName]: { baseUrl: profile.baseUrl, oauth: { ...current, ...tokens } } }
    };
  });
  return accessToken;
}
