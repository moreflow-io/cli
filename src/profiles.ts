import type { CliIo } from './io.js';
import { CliUsageError } from './usage-error.js';

/** A browser login: the registered client, where to refresh, and the current tokens. */
export type OAuthCredential = {
  issuer: string;
  oauthClientId: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds at which the access token stops working. */
  expiresAt: number;
  scope: string;
};

/** One saved connection: where to call, with either a static API token or a browser login. */
export type Profile = { baseUrl: string; token: string } | { baseUrl: string; oauth: OAuthCredential };

export type ProfileStore = {
  activeProfile: string | undefined;
  profiles: Record<string, Profile>;
};

const storeVersion = 1;
const profileNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export const defaultProfileName = 'default';

export function checkedProfileName(name: string): string {
  if (!profileNamePattern.test(name)) {
    throw new CliUsageError(
      `A profile name is 1 to 64 letters, digits, dots, dashes or underscores and starts with a letter or digit, got ${name}.`,
      'moreflow auth --help'
    );
  }
  return name;
}

/** The file that holds the profiles: per user, outside any project directory. */
export function profileStorePath(io: CliIo): string {
  const separator = io.platform === 'win32' ? '\\' : '/';
  const configHome =
    io.env.XDG_CONFIG_HOME?.trim() ||
    (io.platform === 'win32' && io.env.APPDATA?.trim()) ||
    [io.homeDir, '.config'].join(separator);
  return [configHome, 'moreflow', 'config.json'].join(separator);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function oauthCredential(value: unknown): OAuthCredential | undefined {
  if (!isRecord(value)) return undefined;
  const { issuer, oauthClientId, tokenEndpoint, revocationEndpoint, accessToken, refreshToken, expiresAt, scope } = value;
  if (
    typeof issuer !== 'string' ||
    typeof oauthClientId !== 'string' ||
    typeof tokenEndpoint !== 'string' ||
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    typeof expiresAt !== 'number'
  ) {
    return undefined;
  }
  return {
    issuer,
    oauthClientId,
    tokenEndpoint,
    ...(typeof revocationEndpoint === 'string' ? { revocationEndpoint } : {}),
    accessToken,
    refreshToken,
    expiresAt,
    scope: typeof scope === 'string' ? scope : ''
  };
}

function parseStore(text: string, path: string): ProfileStore {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliUsageError(`${path} is not valid JSON. Fix or delete it, then run moreflow auth login.`, 'moreflow auth --help');
  }
  const profiles: Record<string, Profile> = {};
  if (isRecord(value) && isRecord(value.profiles)) {
    for (const [name, entry] of Object.entries(value.profiles)) {
      if (!isRecord(entry) || typeof entry.baseUrl !== 'string') continue;
      const oauth = oauthCredential(entry.oauth);
      if (oauth !== undefined) profiles[name] = { baseUrl: entry.baseUrl, oauth };
      else if (typeof entry.token === 'string') profiles[name] = { baseUrl: entry.baseUrl, token: entry.token };
    }
  }
  const active = isRecord(value) && typeof value.activeProfile === 'string' ? value.activeProfile : undefined;
  return { activeProfile: active !== undefined && Object.hasOwn(profiles, active) ? active : undefined, profiles };
}

/** Reads the saved profiles; a missing file is an empty store. */
export async function loadProfiles(io: CliIo): Promise<ProfileStore> {
  const path = profileStorePath(io);
  let text: string;
  try {
    text = await io.readFile(path);
  } catch {
    return { activeProfile: undefined, profiles: {} };
  }
  return parseStore(text, path);
}

/** Writes the profiles readable by the owner only: the file holds bearer tokens. */
async function saveProfiles(io: CliIo, store: ProfileStore): Promise<void> {
  await io.writePrivateFile(
    profileStorePath(io),
    `${JSON.stringify({ version: storeVersion, activeProfile: store.activeProfile ?? null, profiles: store.profiles }, null, 2)}\n`
  );
}

/**
 * Changes the saved profiles: reads the store, applies the change and writes
 * it back while holding the store's lock, so parallel commands never overwrite
 * each other's logins or rotated tokens.
 */
export async function updateProfiles(
  io: CliIo,
  change: (store: ProfileStore) => ProfileStore | Promise<ProfileStore>
): Promise<ProfileStore> {
  return io.withFileLock(profileStorePath(io), async () => {
    const changed = await change(await loadProfiles(io));
    await saveProfiles(io, changed);
    return changed;
  });
}
