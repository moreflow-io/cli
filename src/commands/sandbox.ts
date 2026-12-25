import { productionApiBaseUrl } from '@moreflow/api/transport';
import { CommandContext, ReportedApiFailure } from '../command-context.js';
import { checkedBaseUrl, checkedConnection, reportProfileShadow } from '../connection.js';
import { type CliIo, type ExitCode, exitCodes } from '../io.js';
import { callMetaMutation, type MetaMutationOutput } from '../meta-operations.js';
import type { ApiSettings } from '../operations-api.js';
import {
  checkedProfileName,
  loadProfiles,
  profileStorePath,
  type SandboxProfileMetadata,
  sandboxOf,
  type TokenProfile,
  updateProfiles,
} from '../profiles.js';
import { CliUsageError } from '../usage-error.js';

const help = 'moreflow sandbox --help';
const signupCheckoutTool = 'moreflow_start_signup_checkout';

export const defaultSandboxProfileName = 'sandbox';

export type SandboxOptions = {
  /** `--profile` */
  profile: string | undefined;
  /** `--base-url` */
  baseUrl: string | undefined;
  /** `--locale` */
  locale: string | undefined;
};

/** The profile metadata and token of the trial sandbox.agentTrial.create returned. */
function createdTrial(trial: MetaMutationOutput<'sandbox.agentTrial.create'>): {
  token: string;
  tokenPrefix: string;
  sandbox: SandboxProfileMetadata;
} {
  return {
    token: trial.apiToken,
    tokenPrefix: trial.tokenPrefix,
    sandbox: {
      kind: trial.kind,
      sandboxAccountId: trial.sandboxAccountId,
      accountSlug: trial.accountSlug,
      locale: trial.locale,
      expiresAt: trial.expiresAt,
      idleExpiresAt: trial.idleExpiresAt,
      mcpUrl: trial.mcpUrl,
      platformMcpUrl: trial.upgrade.platformMcpUrl,
      signupUrl: trial.upgrade.signupUrl,
    },
  };
}

/**
 * The sandbox metadata as printed: marked disposable, with whether its hard expiry passed by the local
 * clock. Every call slides the idle expiry on the server, so the saved `idleExpiresAt` is only what the
 * CLI last learned and never marks an actively used trial expired.
 */
export function sandboxSummary(sandbox: SandboxProfileMetadata, now: number) {
  const ends = Date.parse(sandbox.expiresAt);
  return {
    mode: 'sandbox',
    disposable: true,
    ...sandbox,
    expired: Number.isFinite(ends) && ends <= now,
    upgrade: { ...(sandbox.signupUrl !== undefined ? { signupUrl: sandbox.signupUrl } : {}), signupCheckoutTool },
  };
}

function checkedLocale(value: string | undefined): 'de' | 'en' {
  if (value === undefined || value === 'en' || value === 'de') return value ?? 'en';
  throw new CliUsageError(`--locale must be de or en, got ${value}.`, help);
}

/** Creates an anonymous agent trial and saves its token as the active profile; no saved credential is sent. */
async function start(io: CliIo, options: SandboxOptions, settings: ApiSettings): Promise<ExitCode> {
  const name = checkedProfileName(options.profile ?? defaultSandboxProfileName);
  const locale = checkedLocale(options.locale);
  const baseUrl = checkedBaseUrl(options.baseUrl ?? (io.env.MOREFLOW_API_BASE_URL?.trim() || productionApiBaseUrl));
  const existing = (await loadProfiles(io)).profiles[name];
  if (existing !== undefined && sandboxOf(existing) === undefined) {
    throw new CliUsageError(
      `Profile ${name} holds a live credential; a sandbox never replaces it. Pass another --profile.`,
      help
    );
  }
  const anonymous = new CommandContext(
    io,
    { baseUrl, token: undefined, profile: undefined, tokenSource: 'none' },
    settings
  );
  io.err({
    type: 'notice',
    code: 'SANDBOX_STARTING',
    message: 'Creating a disposable workspace with demo data. This can take up to a minute.',
  });
  const { body } = await callMetaMutation(anonymous, 'sandbox.agentTrial.create', { locale });
  const trial = createdTrial(body);
  const profile: TokenProfile = { baseUrl, token: trial.token, sandbox: trial.sandbox };
  await updateProfiles(io, (store) => ({ activeProfile: name, profiles: { ...store.profiles, [name]: profile } }));
  const shadow = reportProfileShadow(io, name);
  io.out(
    JSON.stringify({
      profile: name,
      activeProfile: name,
      ...shadow,
      baseUrl,
      tokenPrefix: trial.tokenPrefix,
      sandbox: sandboxSummary(trial.sandbox, io.now()),
      notes: [
        'A disposable agent trial: it ends 2 hours after creation or after 1 hour without activity, and nothing in it carries over to a real account.',
        'AI calls have a EUR 0 budget in the trial.',
        `The trial token is saved in profile ${name} and never printed. ${shadow?.message ?? 'moreflow call and the other commands use it.'} To connect an MCP client to ${trial.sandbox.mcpUrl}, read the token from that profile in ${profileStorePath(io)}.`,
        `To keep working for real, sign up${trial.sandbox.signupUrl !== undefined ? ` at ${trial.sandbox.signupUrl}` : ''} or call ${signupCheckoutTool} on the platform MCP.`,
        'End it early with moreflow sandbox end.',
      ],
    })
  );
  return exitCodes.ok;
}

/** The named or active profile, refused unless it is a sandbox trial. */
async function sandboxProfile(
  io: CliIo,
  requested: string | undefined
): Promise<{ name: string; profile: TokenProfile; sandbox: SandboxProfileMetadata; active: boolean }> {
  const store = await loadProfiles(io);
  const name = requested !== undefined ? checkedProfileName(requested) : store.activeProfile;
  if (name === undefined)
    throw new CliUsageError('There is no active profile. Start a trial with moreflow sandbox start.', help);
  const profile = store.profiles[name];
  if (profile === undefined)
    throw new CliUsageError(`There is no profile ${name}. Run moreflow auth status to list the profiles.`, help);
  const sandbox = sandboxOf(profile);
  if (sandbox === undefined || !('token' in profile)) {
    throw new CliUsageError(
      `Profile ${name} is not a sandbox trial; moreflow sandbox never touches a live credential. Start a trial with moreflow sandbox start.`,
      help
    );
  }
  return { name, profile, sandbox, active: store.activeProfile === name };
}

/** Prints the trial's saved metadata without calling the API. */
async function status(io: CliIo, options: SandboxOptions): Promise<ExitCode> {
  const { name, profile, sandbox, active } = await sandboxProfile(io, options.profile);
  io.out(
    JSON.stringify({
      profile: name,
      active,
      ...reportProfileShadow(io, name),
      baseUrl: profile.baseUrl,
      sandbox: sandboxSummary(sandbox, io.now()),
    })
  );
  return exitCodes.ok;
}

/** Ends the trial on the server, then forgets its profile; a trial the server no longer knows is forgotten too. */
async function end(io: CliIo, options: SandboxOptions, settings: ApiSettings): Promise<ExitCode> {
  const { name, profile, sandbox } = await sandboxProfile(io, options.profile);
  const connection = checkedConnection({
    baseUrl: profile.baseUrl,
    token: profile.token,
    profile: name,
    tokenSource: 'profile',
  });
  let alreadyEnded = false;
  try {
    await callMetaMutation(
      new CommandContext(io, connection, settings),
      'sandbox.agentTrial.delete',
      { confirm: true },
      { idempotencyKey: crypto.randomUUID() }
    );
  } catch (error) {
    const gone =
      error instanceof ReportedApiFailure &&
      (error.report.exitCode === exitCodes.unauthenticated || error.report.exitCode === exitCodes.notFound);
    if (!gone) throw error;
    alreadyEnded = true;
  }
  let activeProfile: string | undefined;
  await updateProfiles(io, (store) => {
    const { [name]: _removed, ...profiles } = store.profiles;
    activeProfile = store.activeProfile === name ? undefined : store.activeProfile;
    return { activeProfile, profiles };
  });
  io.out(
    JSON.stringify({
      removedProfile: name,
      sandboxAccountId: sandbox.sandboxAccountId,
      ended: true,
      alreadyEnded,
      activeProfile: activeProfile ?? null,
    })
  );
  return exitCodes.ok;
}

/** `moreflow sandbox start | status | end`: a disposable agent trial workspace. */
export async function runSandbox(
  io: CliIo,
  positionals: readonly string[],
  options: SandboxOptions,
  settings: ApiSettings
): Promise<ExitCode> {
  const [action, ...extra] = positionals;
  if (extra.length > 0) throw new CliUsageError(`moreflow sandbox ${action ?? ''} takes no further arguments.`, help);
  if (options.locale !== undefined && action !== 'start')
    throw new CliUsageError('--locale applies to moreflow sandbox start only.', help);
  if (options.baseUrl !== undefined && action !== 'start') {
    throw new CliUsageError(
      '--base-url applies to moreflow sandbox start only; a trial stays at the API that created it.',
      help
    );
  }
  switch (action) {
    case 'start':
      return start(io, options, settings);
    case 'status':
      return status(io, options);
    case 'end':
      return end(io, options, settings);
    default:
      throw new CliUsageError('Use moreflow sandbox start, status or end.', help);
  }
}
