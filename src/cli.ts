import { parseArgs } from 'node:util';
import { CommandContext, ReportedApiFailure } from './command-context.js';
import { ApprovalWaitStopped } from './commands/approval-wait.js';
import { runAuth, runWhoami } from './commands/auth.js';
import { runCall } from './commands/call.js';
import { type ListPagingOptions, runDescribe, runFind, runModules } from './commands/discovery.js';
import { runSandbox } from './commands/sandbox.js';
import { resolveConnection } from './connection.js';
import {
  approvalWaitFailureReport,
  cancelledFailureReport,
  type FailureReport,
  oauthFailureReport,
  unexpectedFailureReport,
  usageFailureReport
} from './failure-output.js';
import { commandNames, helpText } from './help.js';
import { type CliIo, type ExitCode, exitCodes } from './io.js';
import { OAuthError } from './oauth/authorization-server.js';
import type { ApiSettings } from './operations-api.js';
import { PromptCancelledError } from './secret-prompt.js';
import { CliUsageError } from './usage-error.js';

const optionSpec = {
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  profile: { type: 'string' },
  'base-url': { type: 'string' },
  account: { type: 'string' },
  'timeout-ms': { type: 'string' },
  'max-retries': { type: 'string' },
  all: { type: 'boolean' },
  'max-items': { type: 'string' },
  confirm: { type: 'boolean' },
  'idempotency-key': { type: 'string' },
  'approval-token': { type: 'string' },
  'wait-for-approval': { type: 'boolean' },
  'approval-timeout': { type: 'string' },
  module: { type: 'string' },
  limit: { type: 'string' },
  full: { type: 'boolean' },
  'with-token': { type: 'boolean' },
  'clear-account': { type: 'boolean' },
  'no-browser': { type: 'boolean' },
  related: { type: 'boolean' },
  cursor: { type: 'string' },
  locale: { type: 'string' }
} as const;

type OptionName = keyof typeof optionSpec;

const everyCommandOptions: readonly OptionName[] = ['help', 'version', 'profile', 'base-url', 'timeout-ms', 'max-retries'];

/** The options each command accepts besides the ones every command takes; a sandbox never acts in a client account. */
const commandOptions: Readonly<Record<string, readonly OptionName[]>> = {
  call: ['account', 'all', 'max-items', 'confirm', 'idempotency-key', 'approval-token', 'wait-for-approval', 'approval-timeout'],
  find: ['account', 'module', 'limit', 'all', 'max-items', 'cursor'],
  modules: ['account', 'limit', 'all', 'max-items', 'cursor'],
  describe: ['account', 'full', 'related'],
  whoami: ['account'],
  auth: ['account', 'with-token', 'no-browser', 'clear-account'],
  sandbox: ['locale']
};

type ParsedOptions = { [Name in OptionName]?: string | boolean | undefined };

function parseCommandLine(argv: readonly string[]): { values: ParsedOptions; positionals: string[] } {
  try {
    return parseArgs({ args: [...argv], options: optionSpec, allowPositionals: true, strict: true });
  } catch (cause) {
    throw new CliUsageError(cause instanceof Error ? cause.message : String(cause));
  }
}

function stringOption(values: ParsedOptions, name: OptionName): string | undefined {
  const value = values[name];
  return typeof value === 'string' ? value : undefined;
}

function integerOption(values: ParsedOptions, name: OptionName, minimum: number): number | undefined {
  const value = stringOption(values, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new CliUsageError(`--${name} must be an integer of at least ${minimum}, got ${value}.`);
  }
  return parsed;
}

function listPagingOptions(values: ParsedOptions): ListPagingOptions {
  return {
    all: values.all === true,
    maxItems: integerOption(values, 'max-items', 1),
    cursor: stringOption(values, 'cursor'),
    limit: integerOption(values, 'limit', 1)
  };
}

function refuseForeignOptions(command: string, values: ParsedOptions) {
  const accepted = new Set<string>([...everyCommandOptions, ...(commandOptions[command] ?? [])]);
  const foreign = Object.keys(values).filter((name) => !accepted.has(name));
  if (foreign.length > 0) {
    throw new CliUsageError(
      `moreflow ${command} does not take ${foreign.map((name) => `--${name}`).join(', ')}.`,
      `moreflow ${command} --help`
    );
  }
}

/** The request settings; the target account comes from the resolved connection. */
function apiSettings(values: ParsedOptions, cliVersion: string): ApiSettings {
  return {
    cliVersion,
    timeoutMs: integerOption(values, 'timeout-ms', 1),
    maxRetries: integerOption(values, 'max-retries', 0)
  };
}

async function runCommand(argv: readonly string[], io: CliIo, cliVersion: string): Promise<ExitCode> {
  const { values, positionals } = parseCommandLine(argv);
  const [command, ...rest] = positionals;
  if (values.version === true) {
    io.out(cliVersion);
    return exitCodes.ok;
  }
  if (command === undefined || command === 'help') {
    io.out(helpText(rest[0]));
    return exitCodes.ok;
  }
  if (!commandNames.includes(command)) {
    throw new CliUsageError(`Unknown command ${command}. Commands: ${commandNames.join(', ')}.`);
  }
  if (values.help === true) {
    io.out(helpText(command));
    return exitCodes.ok;
  }
  refuseForeignOptions(command, values);
  const settings = apiSettings(values, cliVersion);
  const connectionOptions = { profile: stringOption(values, 'profile'), baseUrl: stringOption(values, 'base-url') };
  const account = stringOption(values, 'account');
  if (command === 'auth') {
    return runAuth(
      io,
      rest,
      {
        ...connectionOptions,
        account,
        withToken: values['with-token'] === true,
        noBrowser: values['no-browser'] === true,
        clearAccount: values['clear-account'] === true
      },
      settings
    );
  }
  if (command === 'sandbox') {
    return runSandbox(io, rest, { ...connectionOptions, locale: stringOption(values, 'locale') }, settings);
  }
  const connection = await resolveConnection(io, { ...connectionOptions, account });
  const accountSettings = { ...settings, ...(connection.targetAccount ? { targetAccountId: connection.targetAccount.id } : {}) };
  // Suggested commands repeat only the flags given explicitly, never an env or profile default.
  const target = { ...connectionOptions, account };
  const context = new CommandContext(io, connection, accountSettings, target);
  switch (command) {
    case 'call':
      return runCall(context, rest, {
        all: values.all === true,
        maxItems: integerOption(values, 'max-items', 1),
        confirm: values.confirm === true,
        idempotencyKey: stringOption(values, 'idempotency-key'),
        approvalToken: stringOption(values, 'approval-token'),
        waitForApproval: values['wait-for-approval'] === true,
        approvalTimeoutSeconds: integerOption(values, 'approval-timeout', 1)
      });
    case 'find':
      return runFind(context, rest, { ...listPagingOptions(values), module: stringOption(values, 'module') });
    case 'modules':
      return runModules(context, rest, listPagingOptions(values));
    case 'whoami':
      return runWhoami(context, rest);
    default:
      return runDescribe(context, rest, { full: values.full === true, related: values.related === true });
  }
}

function failureReport(error: unknown): FailureReport {
  if (error instanceof ReportedApiFailure) return error.report;
  if (error instanceof ApprovalWaitStopped) return approvalWaitFailureReport(error.end);
  if (error instanceof CliUsageError) return usageFailureReport(error);
  if (error instanceof OAuthError) return oauthFailureReport(error);
  if (error instanceof PromptCancelledError) return cancelledFailureReport(error);
  return unexpectedFailureReport(error);
}

/**
 * Runs one command line. Results go to stdout; stderr is NDJSON notices, and a
 * failure ends with one `{ "type": "error" }` line and an exit code that names its error category.
 */
export async function runCli(argv: readonly string[], io: CliIo, cliVersion: string): Promise<ExitCode> {
  try {
    return await runCommand(argv, io, cliVersion);
  } catch (error) {
    const report = failureReport(error);
    io.err({ type: 'error', ...report.body });
    return report.exitCode;
  }
}
