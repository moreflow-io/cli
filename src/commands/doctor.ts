import { normalizeBaseUrl, tokenEnvironmentMismatchReason, unsafeBaseUrlReason } from '@moreflow/api/transport';
import { isUuid } from '@moreflow/types/domain/uuid';
import { CommandContext, ReportedApiFailure } from '../command-context.js';
import {
  type ConnectionOptions,
  profileShadow,
  resolveSelectedConnection,
  resolveTargetAccount,
  selectCredential,
  type TargetAccount,
} from '../connection.js';
import { oauthFailureReport } from '../failure-output.js';
import { type CliIo, type ExitCode, exitCodes } from '../io.js';
import { callMetaOperation } from '../meta-operations.js';
import { OAuthError } from '../oauth/authorization-server.js';
import type { ApiSettings } from '../operations-api.js';
import { checkedProfileName, type ProfileStore, parseStore, profileStorePath, sandboxOf } from '../profiles.js';
import { shellQuote } from '../suggested-command.js';

type Check = { id: string; status: 'pass' | 'warn' | 'fail'; message: string; next?: string };

export async function runDoctor(
  io: CliIo,
  options: ConnectionOptions,
  settings: ApiSettings,
  offline: boolean
): Promise<ExitCode> {
  const checks: Check[] = [];
  let code: ExitCode = exitCodes.ok;
  function fail(id: string, message: string, next: string, exit: ExitCode = exitCodes.usage) {
    checks.push({ id, status: 'fail', message, next });
    if (code === exitCodes.ok) code = exit;
  }
  function pass(id: string, message: string) {
    checks.push({ id, status: 'pass', message });
  }
  const path = profileStorePath(io);
  let store: ProfileStore = { activeProfile: undefined, profiles: {} };
  try {
    const mode = await io.fileMode(path);
    if (mode === undefined) {
      checks.push({ id: 'store', status: 'warn', message: 'No profile store at ' + path, next: 'moreflow auth login' });
    } else {
      pass('store', path);
      if (io.platform !== 'win32') {
        if (mode === 0o600) pass('permissions', 'Profile store mode is 0600.');
        else fail('permissions', 'Profile store must have mode 0600.', 'chmod 600 ' + shellQuote(path));
      }
      store = parseStore(await io.readFile(path), path, true);
      pass('config', 'Profile store contains valid JSON.');
    }
  } catch {
    fail(
      'config',
      'Cannot read or parse ' + path + '. Repair the profile store and retry.',
      'moreflow doctor --offline'
    );
  }

  const selection = selectCredential(io, options, store);
  const { name, profile, environmentToken } = selection;
  const token = environmentToken ?? (profile && 'token' in profile ? profile.token : undefined);
  const oauth = profile && 'oauth' in profile ? profile.oauth : undefined;
  const tokenSource = environmentToken ? 'environment' : oauth ? 'oauth_profile' : token ? 'profile' : 'none';
  const login = 'moreflow auth login';
  let profileName: string | null = null;
  if (name !== undefined) {
    try {
      profileName = checkedProfileName(name);
    } catch {
      fail('profile', 'Invalid profile name.', 'moreflow auth status');
    }
  }
  if (name !== undefined && !profile) fail('credential', 'Selected profile is missing.', 'moreflow auth status');
  else if (!oauth && !token?.trim()) fail('credential', 'No credential selected.', login, exitCodes.unauthenticated);
  else pass('credential', 'Credential source is ' + tokenSource + '.');

  const reference = options.profile ?? store.activeProfile ?? io.env.MOREFLOW_PROFILE?.trim();
  const shadow = reference && profileShadow(io, reference);
  if (shadow) {
    checks.push({
      id: 'shadow',
      status: 'warn',
      message: shadow.shadowedBy + ' overrides the profile on commands without --profile.',
      next: shadow.next,
    });
  }
  if (oauth && (!oauth.refreshToken.trim() || !oauth.accessToken.trim() || unsafeBaseUrlReason(oauth.tokenEndpoint))) {
    fail('oauth', 'Incomplete OAuth login or unsafe refresh URL.', login);
  }
  const baseUrl = normalizeBaseUrl(selection.baseUrl);
  const safe = unsafeBaseUrlReason(baseUrl) === undefined;
  const url = safe ? new URL(baseUrl) : undefined;
  if (!url || url.username || url.password || url.search || url.hash) {
    fail('baseUrl', 'Use HTTPS or loopback HTTP without credentials, query or fragment.', 'moreflow doctor --help');
  } else {
    pass('baseUrl', 'API URL uses HTTPS or loopback HTTP.');
    if (oauth && profile && normalizeBaseUrl(profile.baseUrl) !== baseUrl) {
      fail(
        'binding',
        'OAuth login is bound to a different API. Remove any --base-url override.',
        'unset MOREFLOW_API_BASE_URL'
      );
    } else if (token && tokenEnvironmentMismatchReason(token, baseUrl)) {
      fail('environment', 'Token environment does not match the API URL.', 'unset MOREFLOW_API_BASE_URL');
    } else if (oauth || token) pass('environment', 'Credential matches the API URL.');
  }
  let targetAccount: TargetAccount | null = null;
  try {
    targetAccount =
      resolveTargetAccount(
        io,
        options.account,
        name && profile ? { profile: name, account: profile.account } : undefined
      ) ?? null;
    pass('account', targetAccount ? 'Target account is a UUID.' : 'Using the credential’s own account.');
  } catch {
    fail('account', 'Invalid target account. Supply a client account UUID.', 'moreflow auth --help');
  }
  const saved =
    profile ?? (reference && Object.hasOwn(store.profiles, reference) ? store.profiles[reference] : undefined);
  if (
    saved &&
    !options.baseUrl &&
    io.env.MOREFLOW_API_BASE_URL?.trim() &&
    baseUrl !== normalizeBaseUrl(saved.baseUrl)
  ) {
    checks.push({
      id: 'baseUrlOverride',
      status: 'warn',
      message: 'MOREFLOW_API_BASE_URL overrides the saved URL.',
      next: 'unset MOREFLOW_API_BASE_URL',
    });
  }
  if (
    saved &&
    options.account === undefined &&
    io.env.MOREFLOW_ACCOUNT_ID?.trim() &&
    io.env.MOREFLOW_ACCOUNT_ID.trim() !== saved.account
  ) {
    checks.push({
      id: 'accountOverride',
      status: 'warn',
      message: 'MOREFLOW_ACCOUNT_ID overrides the profile target.',
      next: 'unset MOREFLOW_ACCOUNT_ID',
    });
  }
  const sandbox = sandboxOf(profile);
  if (sandbox) {
    if (!(Date.parse(sandbox.expiresAt) > io.now()))
      fail('sandbox', 'Trial expired or has invalid expiry.', 'moreflow sandbox start', exitCodes.failedPrecondition);
    else if (Date.parse(sandbox.idleExpiresAt) <= io.now())
      checks.push({
        id: 'sandbox',
        status: 'warn',
        message: 'Initial idle deadline passed. Activity may have extended it.',
        next: 'moreflow whoami',
      });
    else pass('sandbox', 'Trial has not reached its expiry.');
  }

  if (!offline && code === exitCodes.ok) {
    try {
      const connection = await resolveSelectedConnection(io, options, selection);
      if (oauth) pass('oauth', 'OAuth access token is current after any required refresh.');
      const context = new CommandContext(io, connection, { ...settings, targetAccountId: targetAccount?.id });
      const { body } = await callMetaOperation(context, 'operations.caller.get', {});
      const { account, kind, grantedScopes } = body;
      if (
        !isUuid(account?.id) ||
        !['live', 'sandbox'].includes(account.mode) ||
        !['api_token', 'oauth_grant'].includes(kind) ||
        !Array.isArray(grantedScopes) ||
        !grantedScopes.every((scope) => typeof scope === 'string')
      ) {
        fail('caller', 'Invalid caller response.', 'moreflow doctor --help', exitCodes.unavailable);
      } else {
        pass('caller', `Account ${account.id} (${account.mode}), ${kind}, ${grantedScopes.length} scopes.`);
        if (targetAccount && account.id.toLowerCase() !== targetAccount.id.toLowerCase())
          fail('target', 'Caller returned a different account.', 'moreflow auth status', exitCodes.permissionDenied);
      }
    } catch (error) {
      if (error instanceof OAuthError)
        fail('oauth', 'OAuth refresh failed.', login, oauthFailureReport(error).exitCode);
      else {
        const exit = error instanceof ReportedApiFailure ? error.report.exitCode : exitCodes.unavailable;
        const auth = exit === exitCodes.unauthenticated || exit === exitCodes.permissionDenied;
        fail(
          'caller',
          auth ? 'API rejected credential or target account.' : 'API caller verification failed.',
          auth ? login : 'moreflow doctor --timeout-ms 60000',
          exit
        );
      }
    }
  }
  // Avoid echoing URL credentials, query strings, or tokens pasted into the profile flag.
  const secrets = [io.env.MOREFLOW_API_TOKEN?.trim(), token, oauth?.accessToken, oauth?.refreshToken];
  const redact = (value: string) =>
    secrets.some((secret) => secret && value.includes(secret)) || /mfo_(live|test)_/iu.test(value)
      ? '[redacted]'
      : value;
  const effective = {
    profile: profileName && redact(profileName),
    tokenSource,
    baseUrl: url ? redact(url.origin + (url.pathname === '/' ? '' : url.pathname)) : null,
    targetAccount,
  };
  io.out(JSON.stringify({ ok: code === exitCodes.ok, effective, checks }));
  return code;
}
