import { parseArgs } from 'node:util';
import { CommandContext, ReportedApiFailure } from './command-context.js';
import { ApprovalWaitStopped } from './commands/approval-wait.js';
import { runAuth, runWhoami } from './commands/auth.js';
import { runCall } from './commands/call.js';
import { completionScript } from './commands/completion.js';
import { type ListPagingOptions, runDescribe, runFind, runModules } from './commands/discovery.js';
import { runDoctor } from './commands/doctor.js';
import { runPlan } from './commands/plan.js';
import { runSandbox } from './commands/sandbox.js';
import { runUpload, UploadTransferError } from './commands/upload.js';
import { resolveConnection } from './connection.js';
import {
  approvalWaitFailureReport,
  cancelledFailureReport,
  type FailureReport,
  oauthFailureReport,
  unexpectedFailureReport,
  uploadTransferFailureReport,
  usageFailureReport,
} from './failure-output.js';
import { commandNames, helpText } from './help.js';
import { type CliIo, type ExitCode, exitCodes } from './io.js';
import { OAuthError } from './oauth/authorization-server.js';
import type { ApiSettings } from './operations-api.js';
import { PromptCancelledError } from './secret-prompt.js';
import { callCommand } from './suggested-command.js';
import { unknownCommandError } from './unknown-command.js';
import { noticeNewerVersion } from './update-notice.js';
import { CliUsageError } from './usage-error.js';

const optionSpec = {
  pretty: { type: 'boolean' },
  table: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  profile: { type: 'string' },
  'base-url': { type: 'string' },
  offline: { type: 'boolean' },
  account: { type: 'string' },
  'timeout-ms': { type: 'string' },
  'max-retries': { type: 'string' },
  all: { type: 'boolean' },
  output: { type: 'string' },
  select: { type: 'string' },
  'max-items': { type: 'string' },
  confirm: { type: 'boolean' },
  'idempotency-key': { type: 'string' },
  'approval-token': { type: 'string' },
  wait: { type: 'boolean' },
  meta: { type: 'boolean' },
  'wait-for-approval': { type: 'boolean' },
  'approval-timeout': { type: 'string' },
  reachable: { type: 'boolean' },
  effect: { type: 'string' },
  kind: { type: 'string' },
  'sandbox-policy': { type: 'string' },
  example: { type: 'boolean' },
  module: { type: 'string' },
  limit: { type: 'string' },
  full: { type: 'boolean' },
  'with-token': { type: 'boolean' },
  'clear-account': { type: 'boolean' },
  'no-browser': { type: 'boolean' },
  check: { type: 'boolean' },
  related: { type: 'boolean' },
  cursor: { type: 'string' },
  purpose: { type: 'string' },
  'content-type': { type: 'string' },
  'file-name': { type: 'string' },
  visibility: { type: 'string' },
  'resource-type': { type: 'string' },
  'resource-id': { type: 'string' },
  'client-id': { type: 'string' },
  metadata: { type: 'string' },
  locale: { type: 'string' },
} as const;

type OptionName = keyof typeof optionSpec;

const everyCommandOptions: readonly OptionName[] = [
  'help',
  'version',
  'profile',
  'base-url',
  'timeout-ms',
  'max-retries',
];

/** The options each command accepts besides the ones every command takes; a sandbox never acts in a client account. */
const commandOptions: Readonly<Record<string, readonly OptionName[]>> = {
  completion: [],
  call: [
    'table',
    'account',
    'all',
    'output',
    'select',
    'cursor',
    'max-items',
    'confirm',
    'idempotency-key',
    'approval-token',
    'wait',
    'meta',
    'wait-for-approval',
    'approval-timeout',
  ],
  find: [
    'table',
    'account',
    'reachable',
    'effect',
    'kind',
    'sandbox-policy',
    'module',
    'limit',
    'all',
    'max-items',
    'cursor',
    'output',
    'select',
  ],
  modules: ['table', 'account', 'limit', 'all', 'max-items', 'cursor', 'output', 'select'],
  describe: ['account', 'example', 'full', 'related'],
  plan: ['account', 'check'],
  whoami: ['account'],
  doctor: ['account', 'offline'],
  auth: ['account', 'with-token', 'no-browser', 'clear-account'],
  upload: [
    'account',
    'purpose',
    'content-type',
    'file-name',
    'visibility',
    'resource-type',
    'resource-id',
    'client-id',
    'metadata',
  ],
  sandbox: ['locale'],
};

type ParsedOptions = { [Name in OptionName]?: string | boolean | undefined };

function suggestCallInput(argv: readonly string[]) {
  const { tokens } = parseArgs({ args: [...argv], options: optionSpec, strict: false, tokens: true });
  const [command, operation] = tokens.filter((token) => token.kind === 'positional');
  if (command?.value !== 'call' || !operation || !/^[\w.-]+$/u.test(operation.value)) return;
  for (const token of tokens) {
    if (token.kind !== 'option' || token.index <= operation.index || !token.rawName.startsWith('--')) continue;
    if (Object.hasOwn(optionSpec, token.name) && token.name !== 'limit') continue;
    const raw = token.value ?? argv[token.index + 1];
    if (typeof raw !== 'string' || raw.startsWith('--')) continue;
    const key = token.name.replace(/-([a-z])/gu, (_, letter: string) => letter.toUpperCase());
    const value = /^-?(0|[1-9]\d*)$/u.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : raw;
    const example = callCommand(operation.value, { [key]: value }, {});
    throw new CliUsageError(`Pass ${token.rawName} as JSON input: ${example}`, 'moreflow call --help');
  }
}

function parseCommandLine(argv: readonly string[]): { values: ParsedOptions; positionals: string[] } {
  try {
    return parseArgs({ args: [...argv], options: optionSpec, allowPositionals: true, strict: true });
  } catch (cause) {
    suggestCallInput(argv);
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
  const parsed = /^[0-9]+$/u.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new CliUsageError(`--${name} must be an integer of at least ${minimum}, got ${value}.`);
  }
  if (name === 'timeout-ms' && parsed > 2_147_483_647) {
    throw new CliUsageError('--timeout-ms must be at most 2147483647.');
  }
  return parsed;
}

function listPagingOptions(values: ParsedOptions): ListPagingOptions {
  return {
    table: values.table === true,
    all: values.all === true,
    output: stringOption(values, 'output'),
    select: stringOption(values, 'select'),
    maxItems: integerOption(values, 'max-items', 1),
    cursor: stringOption(values, 'cursor'),
    limit: integerOption(values, 'limit', 1),
  };
}

function refuseForeignOptions(command: string, values: ParsedOptions) {
  const accepted = new Set<string>([...everyCommandOptions, ...(commandOptions[command] ?? [])]);
  if (command !== 'completion') accepted.add('pretty');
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
    maxRetries: integerOption(values, 'max-retries', 0),
  };
}

async function runCommand(
  argv: readonly string[],
  io: CliIo,
  cliVersion: string,
  onApiCommand: () => void
): Promise<ExitCode> {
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
    throw unknownCommandError(command, rest, {
      profile: stringOption(values, 'profile'),
      account: stringOption(values, 'account'),
      baseUrl: stringOption(values, 'base-url'),
    });
  }
  if (values.help === true) {
    io.out(helpText(command));
    return exitCodes.ok;
  }
  if (command === 'call' && values.limit !== undefined) suggestCallInput(argv);
  refuseForeignOptions(command, values);
  if (command === 'completion') {
    io.out(completionScript(rest));
    return exitCodes.ok;
  }
  if (values.table && values.pretty) throw new CliUsageError('--table cannot be combined with --pretty.');
  if (values.table && values.output !== undefined) throw new CliUsageError('--table cannot be combined with --output.');
  if (values.pretty && values.all) throw new CliUsageError('--pretty cannot be combined with --all (NDJSON).');
  const activeIo: CliIo = values.pretty
    ? { ...io, out: (line) => io.out(JSON.stringify(JSON.parse(line), null, 2)) }
    : io;
  const settings = apiSettings(values, cliVersion);
  const connectionOptions = { profile: stringOption(values, 'profile'), baseUrl: stringOption(values, 'base-url') };
  const account = stringOption(values, 'account');
  if (command === 'doctor') {
    if (rest.length) throw new CliUsageError('Usage: moreflow doctor [--offline]');
    return runDoctor(activeIo, { ...connectionOptions, account }, settings, values.offline === true);
  }
  if (command === 'auth') {
    return runAuth(
      activeIo,
      rest,
      {
        ...connectionOptions,
        account,
        withToken: values['with-token'] === true,
        noBrowser: values['no-browser'] === true,
        clearAccount: values['clear-account'] === true,
      },
      settings
    );
  }
  if (command === 'sandbox') {
    return runSandbox(activeIo, rest, { ...connectionOptions, locale: stringOption(values, 'locale') }, settings);
  }
  const connection = await resolveConnection(activeIo, { ...connectionOptions, account });
  const accountSettings = {
    ...settings,
    ...(connection.targetAccount ? { targetAccountId: connection.targetAccount.id } : {}),
  };
  onApiCommand();
  // Suggested commands repeat only the flags given explicitly, never an env or profile default.
  const target = { ...connectionOptions, account };
  const context = new CommandContext(activeIo, connection, accountSettings, target);
  switch (command) {
    case 'upload':
      return runUpload(context, rest, {
        purpose: stringOption(values, 'purpose'),
        contentType: stringOption(values, 'content-type'),
        fileName: stringOption(values, 'file-name'),
        visibility: stringOption(values, 'visibility'),
        resourceType: stringOption(values, 'resource-type'),
        resourceId: stringOption(values, 'resource-id'),
        clientId: stringOption(values, 'client-id'),
        metadata: stringOption(values, 'metadata'),
      });
    case 'plan':
      return runPlan(context, rest, values.check === true);
    case 'call':
      return runCall(context, rest, {
        table: values.table === true,
        all: values.all === true,
        output: stringOption(values, 'output'),
        select: stringOption(values, 'select'),
        cursor: stringOption(values, 'cursor'),
        maxItems: integerOption(values, 'max-items', 1),
        confirm: values.confirm === true,
        idempotencyKey: stringOption(values, 'idempotency-key'),
        approvalToken: stringOption(values, 'approval-token'),
        wait: values.wait === true,
        meta: values.meta === true,
        waitForApproval: values['wait-for-approval'] === true,
        approvalTimeoutSeconds: integerOption(values, 'approval-timeout', 1),
      });
    case 'find':
      return runFind(context, rest, {
        ...listPagingOptions(values),
        module: stringOption(values, 'module'),
        reachable: values.reachable === true ? true : undefined,
        effect: stringOption(values, 'effect'),
        kind: stringOption(values, 'kind'),
        sandboxPolicy: stringOption(values, 'sandbox-policy'),
      });
    case 'modules':
      return runModules(context, rest, listPagingOptions(values));
    case 'whoami':
      return runWhoami(context, rest);
    default:
      return runDescribe(context, rest, {
        example: values.example === true,
        full: values.full === true,
        related: values.related === true,
      });
  }
}

function failureReport(error: unknown): FailureReport {
  if (error instanceof ReportedApiFailure) return error.report;
  if (error instanceof ApprovalWaitStopped) return approvalWaitFailureReport(error.end);
  if (error instanceof CliUsageError) return usageFailureReport(error);
  if (error instanceof OAuthError) return oauthFailureReport(error);
  if (error instanceof PromptCancelledError) return cancelledFailureReport(error);
  if (error instanceof UploadTransferError) return uploadTransferFailureReport(error);
  return unexpectedFailureReport(error);
}

/**
 * Runs one command line. Results go to stdout; stderr is NDJSON notices, and a
 * failure ends with one `{ "type": "error" }` line and an exit code that names its error category.
 */
export async function runCli(argv: readonly string[], io: CliIo, cliVersion: string): Promise<ExitCode> {
  let callsApi = false;
  const onApiCommand = () => {
    callsApi = true;
  };
  try {
    const exitCode = await runCommand(argv, io, cliVersion, onApiCommand);
    if (callsApi) await noticeNewerVersion(io, cliVersion);
    return exitCode;
  } catch (error) {
    const report = failureReport(error);
    if (callsApi) await noticeNewerVersion(io, cliVersion);
    io.err({ type: 'error', ...report.body });
    return report.exitCode;
  }
}
