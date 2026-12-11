import {
  type ApiTokenProvider,
  normalizeBaseUrl,
  productionApiBaseUrl,
  tokenEnvironmentMismatchReason,
  unsafeBaseUrlReason
} from '@moreflow/api/transport';
import { isUuid } from '@moreflow/types/domain/uuid';
import type { CliIo } from './io.js';
import { createOAuthTokenProvider } from './oauth/session.js';
import { checkedProfileName, loadProfiles } from './profiles.js';
import { CliUsageError } from './usage-error.js';

/** Where a call goes, with which token, and where both came from. */
export type Connection = {
  baseUrl: string;
  /** A static token, or the refreshing provider of an OAuth profile, resolved before every request. */
  token: string | ApiTokenProvider | undefined;
  /** The profile the token came from; undefined for the environment variable or no token. */
  profile: string | undefined;
  tokenSource: 'environment' | 'profile' | 'oauth_profile' | 'none';
  /** The client account calls act in (`X-Moreflow-Account-Id`), and where it came from. */
  targetAccount?: TargetAccount | undefined;
};

export type TargetAccount = { id: string; source: 'flag' | 'env' | 'profile' };

export type ConnectionOptions = {
  /** `--profile` */
  profile: string | undefined;
  /** `--base-url` */
  baseUrl: string | undefined;
  /** `--account` */
  account?: string | undefined;
};

const accountHelp = 'moreflow auth --help';

/** A target account id is the account's UUID, as the API checks `X-Moreflow-Account-Id`. */
function checkedAccountId(account: string, source: string, recovery: string): string {
  if (!isUuid(account)) {
    throw new CliUsageError(`${source} must be an account UUID such as 3f2c8a1e-5b7d-4c9a-8e21-6d0f4b2a9c17, got ${account}. ${recovery}`, accountHelp);
  }
  return account;
}

/** A `--account` value: absent, or an account UUID. */
export function checkedAccountFlag(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const account = value.trim();
  if (account === '') throw new CliUsageError('--account needs an account id.', accountHelp);
  return checkedAccountId(account, '--account', 'Pass the UUID of the client account.');
}

/** The saved target account of a profile, if it has one. */
export type ProfileAccount = { profile: string; account: string | undefined };

/**
 * The target account: `--account`, then `MOREFLOW_ACCOUNT_ID`, then the saved
 * account of the profile the credential came from. A token from
 * MOREFLOW_API_TOKEN never inherits a profile's account.
 */
export function resolveTargetAccount(io: CliIo, flag: string | undefined, saved?: ProfileAccount): TargetAccount | undefined {
  const fromFlag = checkedAccountFlag(flag);
  if (fromFlag !== undefined) return { id: fromFlag, source: 'flag' };
  const fromEnv = io.env.MOREFLOW_ACCOUNT_ID?.trim();
  if (fromEnv) return { id: checkedAccountId(fromEnv, 'MOREFLOW_ACCOUNT_ID', 'Set it to the UUID of the client account, or unset it.'), source: 'env' };
  const fromProfile = saved !== undefined ? checkedSavedAccount(saved) : undefined;
  return fromProfile !== undefined ? { id: fromProfile, source: 'profile' } : undefined;
}

/** A profile's saved target account, refused with its fix when it is not an account UUID. */
export function checkedSavedAccount(saved: ProfileAccount): string | undefined {
  if (saved.account === undefined) return undefined;
  return checkedAccountId(
    saved.account,
    `The saved account of profile ${saved.profile}`,
    `Run moreflow auth use ${saved.profile} --account <accountId>, or moreflow auth use ${saved.profile} --clear-account.`
  );
}

/** A base URL a credential may be sent to: TLS, or a loopback runtime. */
export function checkedBaseUrl(value: string): string {
  const reason = unsafeBaseUrlReason(value);
  if (reason !== undefined) throw new CliUsageError(reason);
  return normalizeBaseUrl(value);
}

function checkTokenEnvironment(token: string, baseUrl: string) {
  const reason = tokenEnvironmentMismatchReason(token, baseUrl);
  if (reason !== undefined) throw new CliUsageError(reason);
}

/** A connection that is safe to use: the base URL is checked and matches the token's environment. */
export function checkedConnection(connection: Connection): Connection {
  const baseUrl = checkedBaseUrl(connection.baseUrl);
  if (typeof connection.token === 'string') checkTokenEnvironment(connection.token, baseUrl);
  return { ...connection, baseUrl };
}

/**
 * Resolves the token and base URL of one command. Token: `--profile`, then
 * `MOREFLOW_API_TOKEN`, then `MOREFLOW_PROFILE`, then the active profile.
 * Base URL: `--base-url`, then `MOREFLOW_API_BASE_URL`, then the profile's,
 * then production. A browser login is bound to the API that issued it.
 * Target account: see resolveTargetAccount.
 */
export async function resolveConnection(io: CliIo, options: ConnectionOptions): Promise<Connection> {
  const environmentToken = io.env.MOREFLOW_API_TOKEN?.trim() || undefined;
  const explicitBaseUrl = options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || undefined);
  if (options.profile === undefined && environmentToken !== undefined) {
    return checkedConnection({
      baseUrl: explicitBaseUrl ?? productionApiBaseUrl,
      token: environmentToken,
      profile: undefined,
      tokenSource: 'environment',
      targetAccount: resolveTargetAccount(io, options.account)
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
    return checkedConnection({
      baseUrl: explicitBaseUrl ?? productionApiBaseUrl,
      token: undefined,
      profile: undefined,
      tokenSource: 'none',
      targetAccount: resolveTargetAccount(io, options.account)
    });
  }
  const targetAccount = resolveTargetAccount(io, options.account, { profile: name, account: profile.account });
  if ('oauth' in profile) {
    const baseUrl = checkedBaseUrl(profile.baseUrl);
    if (explicitBaseUrl !== undefined && checkedBaseUrl(explicitBaseUrl) !== baseUrl) {
      throw new CliUsageError(
        `Profile ${name} is a browser login at ${baseUrl}; its tokens are not sent to ${explicitBaseUrl}. Log in to that API with its own profile.`,
        'moreflow auth --help'
      );
    }
    const token = await createOAuthTokenProvider(io, name, profile.oauth);
    return { baseUrl, token, profile: name, tokenSource: 'oauth_profile', targetAccount };
  }
  return checkedConnection({
    baseUrl: explicitBaseUrl ?? profile.baseUrl,
    token: profile.token,
    profile: name,
    tokenSource: 'profile',
    targetAccount
  });
}
