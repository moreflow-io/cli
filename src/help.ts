import { type CliCommandSpec, type CliOptionSpec, cliCommandNames, cliSpec, findCliCommand } from './spec.js';

const WIDTH = 78;

/** Wraps text to the help width, indenting every line after the first by `hang`. */
function wrap(text: string, indent: number, hang = indent): string {
  const lines: string[] = [];
  let line = '';
  let prefix = ' '.repeat(indent);
  for (const word of text.split(/\s+/u).filter(Boolean)) {
    if (line && prefix.length + line.length + 1 + word.length > WIDTH) {
      lines.push(prefix + line);
      line = word;
      prefix = ' '.repeat(hang);
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  lines.push(prefix + line);
  return lines.join('\n');
}

/** Two columns: the term padded to `column`, then the wrapped text. */
function row(term: string, text: string, indent: number, column: number): string {
  const head = `${' '.repeat(indent)}${term}`;
  if (head.length + 2 > column) return `${head}\n${wrap(text, column)}`;
  return head.padEnd(column) + wrap(text, column).trimStart();
}

function columnFor(terms: readonly string[], indent: number): number {
  return Math.min(indent + Math.max(...terms.map((term) => term.length)) + 2, 42);
}

function optionRows(options: readonly CliOptionSpec[], detailed: boolean): string {
  const column = columnFor(
    options.map((option) => option.flag),
    2
  );
  return options.map((option) => row(option.flag, detailed ? (option.detail ?? option.summary) : option.summary, 2, column)).join('\n');
}

function renderOverview(): string {
  const operations = cliSpec.commands.filter((command) => command.group === 'operations');
  const opColumn = columnFor(
    operations.map((command) => command.synopsis),
    2
  );
  const authRows = [
    ...cliSpec.authModes.filter((mode) => mode.id === 'oauth' || mode.id === 'api-token').map((mode) => ({ term: mode.usage, text: mode.summary })),
    ...cliSpec.commands.filter((command) => command.name === 'whoami' || command.name === 'sandbox').map((command) => ({ term: command.synopsis, text: command.summary }))
  ];
  const authColumn = Math.max(opColumn, columnFor(authRows.map((entry) => entry.term), 2));
  const globals = cliSpec.globalOptions.filter((option) => option.flag !== '--help' && option.flag !== '--version');
  const exitCodes = cliSpec.exitCodes.map((exit) => `${exit.code} ${exit.short}`).join(', ');
  return [
    `${cliSpec.binary}: ${cliSpec.tagline}`,
    '',
    wrap('Every capability of Moreflow is an operation with an id such as clients.list. Find one, read its contract, call it:', 0),
    '',
    operations.map((command) => row(command.synopsis, command.summary, 2, Math.max(opColumn, authColumn))).join('\n'),
    '',
    'The input is one JSON object with the exact property names from describe:',
    cliSpec.inputExamples.map((example) => `  ${example.command}`).join('\n'),
    '',
    wrap(
      'Results are JSON on stdout. stderr is NDJSON: notices are {"type":"notice"}, and a failure ends with one {"type":"error"} object with the error (code, category, message), a "next" command when the API names a recovery, and a "hint".',
      0
    ),
    '',
    'Authentication:',
    authRows.map((entry) => row(entry.term, entry.text, 2, authColumn)).join('\n'),
    wrap(
      `Or set MOREFLOW_API_TOKEN for one shell. MOREFLOW_API_BASE_URL selects another environment (default ${cliSpec.defaultBaseUrl}).`,
      0
    ),
    '',
    'Options for every command:',
    optionRows(globals, false),
    '  --help, --version',
    '',
    wrap(`Exit codes: ${exitCodes}.`, 0),
    '',
    `Run ${cliSpec.binary} <command> --help for one command.`
  ].join('\n');
}

function renderCommand(command: CliCommandSpec): string {
  const sections: string[] = [command.usage.join('\n'), command.description.map((paragraph) => wrap(paragraph, 0)).join('\n\n')];
  if (command.subcommands.length > 0) {
    const column = columnFor(
      command.subcommands.map((subcommand) => subcommand.name),
      2
    );
    sections.push(command.subcommands.map((subcommand) => row(subcommand.name, subcommand.detail, 2, column)).join('\n'));
  }
  if (command.options.length > 0) sections.push(`Options:\n${optionRows(command.options, true)}`);
  for (const note of command.notes) sections.push(wrap(note, 0));
  if (command.examples.length > 0) {
    sections.push(`Examples:\n${command.examples.map((example) => `  ${example.command}`).join('\n')}`);
  }
  return sections.join('\n\n');
}

export const commandNames: readonly string[] = cliCommandNames;

/** The help text of one command, or the overview. */
export function helpText(command: string | undefined): string {
  const spec = command === undefined ? undefined : findCliCommand(command);
  return spec === undefined ? renderOverview() : renderCommand(spec);
}
