import { productionApiBaseUrl } from '@moreflow/api/transport';
import { CommandContext } from '../command-context.js';
import {
  type Connection,
  checkedAccountFlag,
  checkedBaseUrl,
  checkedConnection,
  checkedSavedAccount,
  reportProfileShadow,
  resolveTargetAccount,
  type TargetAccount,
} from '../connection.js';
import { type CliIo, type ExitCode, exitCodes } from '../io.js';
import { callMetaOperation } from '../meta-operations.js';
import { revokeRefreshToken } from '../oauth/authorization-server.js';
import { loginWithBrowser } from '../oauth/browser-login.js';
import { loginWithDeviceCode } from '../oauth/device-login.js';
import type { ApiSettings } from '../operations-api.js';
import {
  checkedProfileName,
  defaultProfileName,
  loadProfiles,
  type Profile,
  profileStorePath,
  sandboxOf,
  updateProfiles,
} from '../profiles.js';
import { CliUsageError } from '../usage-error.js';
import { sandboxSummary } from './sandbox.js';

const help = 'moreflow auth --help';

/** The operation any valid credential may call to learn which account and grant it acts as. */

export type AuthOptions = {
  /** `--profile` */
  profile: string | undefined;
  /** `--base-url` */
  baseUrl: string | undefined;
  /** `--account`: the target account to verify and save (login) or save (use). */
  account: string | undefined;
  /** `--with-token`: save an API token instead of logging in through the browser. */
  withToken: boolean;
  /** `--no-browser`: sign in through OAuth device authorization (RFC 8628), without opening a browser or binding a loopback port. */
  noBrowser: boolean;
  /** `--clear-account`: remove the saved target account (login, use). */
  clearAccount: boolean;
};

function accountField(account: string | undefined): { account?: string } {
  return account !== undefined ? { account } : {};
}

/** The target account as printed: its id and where it came from, or null. */
function targetAccountOutput(target: TargetAccount | undefined): TargetAccount | null {
  return target ?? null;
}

/** Shows enough of a Moreflow token to recognise it, and nothing of any other credential. */
function tokenPrefix(token: string): string | undefined {
  return /^mfo_(?:live|test)_/u.test(token) ? `${token.slice(0, 12)}…` : undefined;
}

async function readToken(io: CliIo): Promise<string> {
  const token = (io.stdinIsTerminal ? await io.promptSecret('Moreflow API token: ') : await io.readStdin()).trim();
  if (token.length === 0) {
    throw new CliUsageError(
      'No token was given. Type it at the prompt, or pipe it in: printf %s "$MOREFLOW_API_TOKEN" | moreflow auth login --with-token. To sign in through the browser instead, run moreflow auth login.',
      help
    );
  }
  return token;
}

/** The credential to save and the connection that proves it works. */
async function newCredential(
  io: CliIo,
  name: string,
  baseUrl: string,
  account: { account?: string },
  options: AuthOptions,
  settings: ApiSettings
): Promise<{ profile: Profile; connection: Connection }> {
  if (!options.withToken) {
    const oauth = options.noBrowser
      ? await loginWithDeviceCode(io, baseUrl, { cliVersion: settings.cliVersion })
      : await loginWithBrowser(io, baseUrl, { cliVersion: settings.cliVersion });
    return {
      profile: { baseUrl, oauth, ...account },
      connection: { baseUrl, token: oauth.accessToken, profile: name, tokenSource: 'oauth_profile' },
    };
  }
  const token = await readToken(io);
  const connection = checkedConnection({ baseUrl, token, profile: name, tokenSource: 'profile' });
  return { profile: { baseUrl, token, ...account }, connection };
}

function checkLoginMode(io: CliIo, options: AuthOptions) {
  if (options.withToken && options.noBrowser) {
    throw new CliUsageError(
      '--no-browser applies to the browser login; --with-token saves an API token. Pass one of them.',
      help
    );
  }
  if (!io.stdinIsTerminal && !options.withToken && !options.noBrowser) {
    throw new CliUsageError(
      'moreflow auth login signs in through the browser and needs a terminal. Pipe an API token with moreflow auth login --with-token, or log in on a headless machine with moreflow auth login --no-browser.',
      help
    );
  }
}

/**
 * Where a login saves its credential and which target account it keeps. Logging in
 * again to a saved profile keeps its API and target account unless a flag (or
 * MOREFLOW_API_BASE_URL) changes them; a sandbox profile is never logged in over.
 */
async function loginTarget(
  io: CliIo,
  name: string,
  options: AuthOptions
): Promise<{ baseUrl: string; targetAccount: TargetAccount | undefined }> {
  if (options.account !== undefined && options.clearAccount) {
    throw new CliUsageError('Pass either --account or --clear-account, not both.', help);
  }
  const flagAccount = checkedAccountFlag(options.account);
  const existing = (await loadProfiles(io)).profiles[name];
  if (sandboxOf(existing) !== undefined) {
    throw new CliUsageError(
      `Profile ${name} holds a sandbox trial; a login never replaces it. Pass another --profile, or end the trial with moreflow sandbox end --profile ${name} first.`,
      help
    );
  }
  const baseUrl = checkedBaseUrl(
    options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || existing?.baseUrl || productionApiBaseUrl)
  );
  if (options.clearAccount) return { baseUrl, targetAccount: undefined };
  if (flagAccount !== undefined) return { baseUrl, targetAccount: { id: flagAccount, source: 'flag' } };
  const saved = checkedSavedAccount({ profile: name, account: existing?.account });
  return { baseUrl, targetAccount: saved !== undefined ? { id: saved, source: 'profile' } : undefined };
}

/**
 * Verifies the credential, and with a target account its access to that account,
 * against the API before it is saved, then makes its profile the active one.
 */
async function login(io: CliIo, options: AuthOptions, settings: ApiSettings): Promise<ExitCode> {
  checkLoginMode(io, options);
  const name = checkedProfileName(options.profile ?? defaultProfileName);
  const { baseUrl, targetAccount } = await loginTarget(io, name, options);
  const { profile, connection } = await newCredential(
    io,
    name,
    baseUrl,
    accountField(targetAccount?.id),
    options,
    settings
  );
  const verifySettings = { ...settings, ...(targetAccount ? { targetAccountId: targetAccount.id } : {}) };
  const { body: caller } = await callMetaOperation(
    new CommandContext(io, { ...connection, targetAccount }, verifySettings),
    'operations.caller.get',
    {}
  );
  await updateProfiles(io, (store) => ({ activeProfile: name, profiles: { ...store.profiles, [name]: profile } }));
  io.out(JSON.stringify({ profile: name, baseUrl, account: profile.account ?? null, caller: caller ?? null }));
  return exitCodes.ok;
}

/** Lists the saved profiles without calling the API and without printing a token. */
async function status(io: CliIo, options: AuthOptions): Promise<ExitCode> {
  const store = await loadProfiles(io);
  const environmentToken = Boolean(io.env.MOREFLOW_API_TOKEN?.trim());
  // The profile a command would use: MOREFLOW_API_TOKEN wins over the active profile unless it names --profile.
  const usedProfile =
    options.profile ?? (environmentToken ? undefined : io.env.MOREFLOW_PROFILE?.trim() || store.activeProfile);
  const usedAccount =
    usedProfile !== undefined ? { profile: usedProfile, account: store.profiles[usedProfile]?.account } : undefined;
  io.out(
    JSON.stringify({
      activeProfile: store.activeProfile ?? null,
      environmentToken,
      targetAccount: targetAccountOutput(resolveTargetAccount(io, options.account, usedAccount)),
      profiles: Object.entries(store.profiles).map(([name, profile]) =>
        'oauth' in profile
          ? {
              name,
              baseUrl: profile.baseUrl,
              kind: profile.oauth.grant === 'device_code' ? 'device_code' : 'browser_login',
              ...accountField(profile.account),
            }
          : {
              name,
              baseUrl: profile.baseUrl,
              kind: 'api_token',
              ...(tokenPrefix(profile.token) !== undefined ? { tokenPrefix: tokenPrefix(profile.token) } : {}),
              ...accountField(profile.account),
              ...(profile.sandbox !== undefined ? { sandbox: sandboxSummary(profile.sandbox, io.now()) } : {}),
            }
      ),
      path: profileStorePath(io),
    })
  );
  return exitCodes.ok;
}

/** Makes a profile the active one; --account sets its target account, --clear-account removes it. */
async function use(io: CliIo, name: string | undefined, options: AuthOptions): Promise<ExitCode> {
  if (name === undefined) throw new CliUsageError('Name the profile: moreflow auth use <profile>.', help);
  if (options.account !== undefined && options.clearAccount) {
    throw new CliUsageError('Pass either --account or --clear-account, not both.', help);
  }
  const account = checkedAccountFlag(options.account);
  let saved: string | undefined;
  await updateProfiles(io, (store) => {
    const current = store.profiles[name];
    if (!Object.hasOwn(store.profiles, name) || current === undefined) {
      throw new CliUsageError(`There is no profile ${name}. Run moreflow auth status to list the profiles.`, help);
    }
    const { account: previous, ...credential } = current;
    const next = options.clearAccount ? undefined : (account ?? previous);
    saved = next;
    return { activeProfile: name, profiles: { ...store.profiles, [name]: { ...credential, ...accountField(next) } } };
  });
  io.out(JSON.stringify({ activeProfile: name, account: saved ?? null, ...reportProfileShadow(io, name) }));
  return exitCodes.ok;
}

/**
 * Forgets a saved credential. A browser login is also ended on the server; an
 * API token stays valid until it is revoked in Moreflow.
 */
async function logout(io: CliIo, options: AuthOptions): Promise<ExitCode> {
  let removed: { name: string; profile: Profile } | undefined;
  await updateProfiles(io, (store) => {
    const name = options.profile ?? store.activeProfile;
    const profile = name !== undefined ? store.profiles[name] : undefined;
    if (name === undefined || profile === undefined) {
      throw new CliUsageError(
        name === undefined ? 'There is no active profile to remove.' : `There is no profile ${name}.`,
        help
      );
    }
    removed = { name, profile };
    const { [name]: _removed, ...profiles } = store.profiles;
    return { activeProfile: store.activeProfile === name ? undefined : store.activeProfile, profiles };
  });
  if (removed === undefined) return exitCodes.internal;
  const { name, profile } = removed;
  if (!('oauth' in profile)) {
    io.out(JSON.stringify({ removedProfile: name }));
    return exitCodes.ok;
  }
  const { revocationEndpoint, oauthClientId, refreshToken } = profile.oauth;
  // The local login is already gone; a server that cannot be reached leaves the grant to expire or be revoked in Moreflow.
  const revoked =
    revocationEndpoint !== undefined &&
    (await revokeRefreshToken(io, { revocationEndpoint, oauthClientId, refreshToken }).catch(() => false));
  io.out(JSON.stringify({ removedProfile: name, revoked }));
  return exitCodes.ok;
}

/** The flags each auth action reads; any other given flag is refused, never silently ignored. */
const actionFlags: Readonly<Record<string, readonly string[]>> = {
  login: ['--profile', '--base-url', '--account', '--clear-account', '--with-token', '--no-browser'],
  status: ['--profile', '--account'],
  use: ['--account', '--clear-account'],
  logout: ['--profile'],
};

function refuseInapplicableFlags(action: string | undefined, options: AuthOptions) {
  const accepted = action !== undefined ? actionFlags[action] : undefined;
  if (accepted === undefined) return;
  const given: Record<string, boolean> = {
    '--profile': options.profile !== undefined,
    '--base-url': options.baseUrl !== undefined,
    '--account': options.account !== undefined,
    '--clear-account': options.clearAccount,
    '--with-token': options.withToken,
    '--no-browser': options.noBrowser,
  };
  const refused = Object.keys(given).filter((flag) => given[flag] && !accepted.includes(flag));
  if (refused.length > 0) {
    throw new CliUsageError(`moreflow auth ${action} does not take ${refused.join(', ')}.`, help);
  }
}

/** `moreflow auth login | status | use | logout`: the saved credential profiles. */
export async function runAuth(
  io: CliIo,
  positionals: readonly string[],
  options: AuthOptions,
  settings: ApiSettings
): Promise<ExitCode> {
  const [action, argument, ...extra] = positionals;
  if (extra.length > 0 || (argument !== undefined && action !== 'use')) {
    throw new CliUsageError(`moreflow auth ${action ?? ''} takes no further arguments.`.replace('  ', ' '), help);
  }
  refuseInapplicableFlags(action, options);
  switch (action) {
    case 'login':
      return login(io, options, settings);
    case 'status':
      return status(io, options);
    case 'use':
      return use(io, argument, options);
    case 'logout':
      return logout(io, options);
    default:
      throw new CliUsageError('Use moreflow auth login, status, use <profile> or logout.', help);
  }
}

/** `moreflow whoami`: asks the API which account and grant the resolved credential acts as. */
export async function runWhoami(context: CommandContext, positionals: readonly string[]): Promise<ExitCode> {
  if (positionals.length > 0) throw new CliUsageError('moreflow whoami takes no arguments.', 'moreflow whoami --help');
  const { body: caller } = await callMetaOperation(context, 'operations.caller.get', {});
  const { profile } = context.connection;
  const sandbox = profile !== undefined ? sandboxOf((await loadProfiles(context.io)).profiles[profile]) : undefined;
  context.io.out(
    JSON.stringify({
      profile: profile ?? null,
      tokenSource: context.connection.tokenSource,
      baseUrl: context.connection.baseUrl,
      targetAccount: targetAccountOutput(context.connection.targetAccount),
      ...(sandbox !== undefined ? { sandbox: sandboxSummary(sandbox, context.io.now()) } : {}),
      caller: caller ?? null,
    })
  );
  return exitCodes.ok;
}
