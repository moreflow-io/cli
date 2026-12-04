import { CommandContext } from '../command-context.js';
import { checkedBaseUrl, checkedConnection, type Connection, productionApiBaseUrl } from '../connection.js';
import { type CliIo, type ExitCode, exitCodes } from '../io.js';
import { revokeRefreshToken } from '../oauth/authorization-server.js';
import { loginWithBrowser } from '../oauth/browser-login.js';
import type { ApiSettings } from '../operations-api.js';
import {
  checkedProfileName,
  defaultProfileName,
  loadProfiles,
  type Profile,
  profileStorePath,
  updateProfiles
} from '../profiles.js';
import { CliUsageError } from '../usage-error.js';

const help = 'moreflow auth --help';

/** The operation any valid credential may call to learn which account and grant it acts as. */
const callerOperationId = 'operations.caller.get';

export type AuthOptions = {
  /** `--profile` */
  profile: string | undefined;
  /** `--base-url` */
  baseUrl: string | undefined;
  /** `--oauth`: log in through the browser instead of saving an API token. */
  oauth: boolean;
  /** `--no-browser`: print the authorization URL without opening it. */
  noBrowser: boolean;
};

/** Shows enough of a Moreflow token to recognise it, and nothing of any other credential. */
function tokenPrefix(token: string): string | undefined {
  return /^mfo_(?:live|test)_/u.test(token) ? `${token.slice(0, 12)}…` : undefined;
}

async function readToken(io: CliIo): Promise<string> {
  const token = (io.stdinIsTerminal ? await io.promptSecret('Moreflow API token: ') : await io.readStdin()).trim();
  if (token.length === 0) {
    throw new CliUsageError(
      'No token was given. Type it at the prompt, or pipe it in: printf %s "$MOREFLOW_API_TOKEN" | moreflow auth login. To sign in through the browser instead, run moreflow auth login --oauth.',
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
  options: AuthOptions,
  settings: ApiSettings
): Promise<{ profile: Profile; connection: Connection }> {
  if (options.oauth) {
    const oauth = await loginWithBrowser(io, baseUrl, { cliVersion: settings.cliVersion, openBrowser: !options.noBrowser });
    return {
      profile: { baseUrl, oauth },
      connection: { baseUrl, token: oauth.accessToken, profile: name, tokenSource: 'oauth_profile' }
    };
  }
  const connection = checkedConnection({ baseUrl, token: await readToken(io), profile: name, tokenSource: 'profile' });
  return { profile: { baseUrl, token: connection.token ?? '' }, connection };
}

/** Verifies the credential against the API before it is saved, then makes its profile the active one. */
async function login(io: CliIo, options: AuthOptions, settings: ApiSettings): Promise<ExitCode> {
  const name = checkedProfileName(options.profile ?? defaultProfileName);
  const baseUrl = checkedBaseUrl(options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || productionApiBaseUrl));
  const { profile, connection } = await newCredential(io, name, baseUrl, options, settings);
  const { body: caller } = await new CommandContext(io, connection, settings).call(callerOperationId, {});
  await updateProfiles(io, (store) => ({ activeProfile: name, profiles: { ...store.profiles, [name]: profile } }));
  io.out(JSON.stringify({ profile: name, baseUrl, caller: caller ?? null }));
  return exitCodes.ok;
}

/** Lists the saved profiles without calling the API and without printing a token. */
async function status(io: CliIo): Promise<ExitCode> {
  const store = await loadProfiles(io);
  io.out(
    JSON.stringify({
      activeProfile: store.activeProfile ?? null,
      // MOREFLOW_API_TOKEN wins over the active profile unless a command names --profile.
      environmentToken: Boolean(io.env.MOREFLOW_API_TOKEN?.trim()),
      profiles: Object.entries(store.profiles).map(([name, profile]) =>
        'oauth' in profile
          ? { name, baseUrl: profile.baseUrl, kind: 'browser_login' }
          : {
              name,
              baseUrl: profile.baseUrl,
              kind: 'api_token',
              ...(tokenPrefix(profile.token) !== undefined ? { tokenPrefix: tokenPrefix(profile.token) } : {})
            }
      ),
      path: profileStorePath(io)
    })
  );
  return exitCodes.ok;
}

async function use(io: CliIo, name: string | undefined): Promise<ExitCode> {
  if (name === undefined) throw new CliUsageError('Name the profile: moreflow auth use <profile>.', help);
  await updateProfiles(io, (store) => {
    if (!Object.hasOwn(store.profiles, name)) {
      throw new CliUsageError(`There is no profile ${name}. Run moreflow auth status to list the profiles.`, help);
    }
    return { ...store, activeProfile: name };
  });
  io.out(JSON.stringify({ activeProfile: name }));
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
      throw new CliUsageError(name === undefined ? 'There is no active profile to remove.' : `There is no profile ${name}.`, help);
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
  if ((options.oauth || options.noBrowser) && action !== 'login') {
    throw new CliUsageError('--oauth and --no-browser apply to moreflow auth login only.', help);
  }
  if (options.noBrowser && !options.oauth) throw new CliUsageError('--no-browser applies only with --oauth.', help);
  switch (action) {
    case 'login':
      return login(io, options, settings);
    case 'status':
      return status(io);
    case 'use':
      return use(io, argument);
    case 'logout':
      return logout(io, options);
    default:
      throw new CliUsageError('Use moreflow auth login, status, use <profile> or logout.', help);
  }
}

/** `moreflow whoami`: asks the API which account and grant the resolved credential acts as. */
export async function runWhoami(context: CommandContext, positionals: readonly string[]): Promise<ExitCode> {
  if (positionals.length > 0) throw new CliUsageError('moreflow whoami takes no arguments.', 'moreflow whoami --help');
  const { body: caller } = await context.call(callerOperationId, {});
  context.io.out(
    JSON.stringify({
      profile: context.connection.profile ?? null,
      tokenSource: context.connection.tokenSource,
      baseUrl: context.connection.baseUrl,
      caller: caller ?? null
    })
  );
  return exitCodes.ok;
}
