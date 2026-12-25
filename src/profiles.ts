import type { CliIo } from './io.js';
import { CliUsageError } from './usage-error.js';

/** How an OAuth login was granted: the browser's authorization code or RFC 8628 device code. */
export type OAuthLoginGrant = 'authorization_code' | 'device_code';

/** An OAuth login: how it was granted, the registered client, where to refresh, and the current tokens. */
export type OAuthCredential = {
  grant: OAuthLoginGrant;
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

/** What `moreflow sandbox start` records about a disposable agent trial workspace. */
export type SandboxProfileMetadata = {
  kind: 'agent_trial';
  sandboxAccountId: string;
  accountSlug: string;
  locale: 'de' | 'en';
  /** ISO time at which the trial ends regardless of activity. */
  expiresAt: string;
  /** ISO time at which the trial ends without activity, as of creation; every call slides it on the server. */
  idleExpiresAt: string;
  mcpUrl: string;
  platformMcpUrl?: string;
  signupUrl?: string;
};

/** A saved static API token; `sandbox` marks the token of a disposable agent trial. */
export type TokenProfile = {
  baseUrl: string;
  token: string;
  sandbox?: SandboxProfileMetadata;
  /** The default target account (`X-Moreflow-Account-Id`) of this profile's commands. */
  account?: string;
};

/**
 * One saved connection: where to call, with either a static API token or a
 * browser login, and optionally the client account its commands act in.
 */
export type Profile = TokenProfile | { baseUrl: string; oauth: OAuthCredential; account?: string };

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
export function profileStorePath(io: Pick<CliIo, 'env' | 'homeDir' | 'platform'>): string {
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
  const {
    grant,
    issuer,
    oauthClientId,
    tokenEndpoint,
    revocationEndpoint,
    accessToken,
    refreshToken,
    expiresAt,
    scope,
  } = value;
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
    // Logins saved before the grant was recorded came from the browser, the only grant the CLI had then.
    grant: grant === 'device_code' ? 'device_code' : 'authorization_code',
    issuer,
    oauthClientId,
    tokenEndpoint,
    ...(typeof revocationEndpoint === 'string' ? { revocationEndpoint } : {}),
    accessToken,
    refreshToken,
    expiresAt,
    scope: typeof scope === 'string' ? scope : '',
  };
}

function sandboxMetadata(value: unknown): SandboxProfileMetadata | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, sandboxAccountId, accountSlug, locale, expiresAt, idleExpiresAt, mcpUrl, platformMcpUrl, signupUrl } =
    value;
  if (
    kind !== 'agent_trial' ||
    typeof sandboxAccountId !== 'string' ||
    typeof accountSlug !== 'string' ||
    (locale !== 'de' && locale !== 'en') ||
    typeof expiresAt !== 'string' ||
    typeof idleExpiresAt !== 'string' ||
    typeof mcpUrl !== 'string'
  ) {
    return undefined;
  }
  return {
    kind,
    sandboxAccountId,
    accountSlug,
    locale,
    expiresAt,
    idleExpiresAt,
    mcpUrl,
    ...(typeof platformMcpUrl === 'string' ? { platformMcpUrl } : {}),
    ...(typeof signupUrl === 'string' ? { signupUrl } : {}),
  };
}

/** The sandbox metadata of a profile, or undefined for a live credential. */
export function sandboxOf(profile: Profile | undefined): SandboxProfileMetadata | undefined {
  return profile !== undefined && 'token' in profile ? profile.sandbox : undefined;
}

export function parseStore(text: string, path: string, strict = false): ProfileStore {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new CliUsageError(
      `${path} is not valid JSON. Fix or delete it, then run moreflow auth login.`,
      'moreflow auth --help'
    );
  }
  const profiles: Record<string, Profile> = {};
  if (isRecord(value) && isRecord(value.profiles)) {
    for (const [name, entry] of Object.entries(value.profiles)) {
      if (!isRecord(entry) || typeof entry.baseUrl !== 'string') continue;
      const account =
        typeof entry.account === 'string' && entry.account.trim() !== '' ? { account: entry.account.trim() } : {};
      const oauth = oauthCredential(entry.oauth);
      if (oauth !== undefined) profiles[name] = { baseUrl: entry.baseUrl, oauth, ...account };
      else if (typeof entry.token === 'string') {
        const sandbox = sandboxMetadata(entry.sandbox);
        profiles[name] = {
          baseUrl: entry.baseUrl,
          token: entry.token,
          ...account,
          ...(sandbox !== undefined ? { sandbox } : {}),
        };
      }
    }
  }
  const active = isRecord(value) && typeof value.activeProfile === 'string' ? value.activeProfile : undefined;
  // Normal reads recover usable entries. Doctor also reports discarded or dangling entries.
  if (
    strict &&
    (!isRecord(value) ||
      !isRecord(value.profiles) ||
      Object.keys(value.profiles).length !== Object.keys(profiles).length ||
      (value.activeProfile != null && (active === undefined || !Object.hasOwn(profiles, active))))
  ) {
    throw new CliUsageError('Invalid profile store.');
  }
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
