/**
 * Renders the sections of packages/cli/README.md that come from spec.ts and
 * syncs them between marker comments. `bun run check:cli-docs` fails when the
 * README differs from this rendering; `--write` regenerates it.
 */
import { type CliOptionSpec, cliSpec } from '@moreflow/sdk-internal/cli-spec';

export const readmeSectionIds = ['commands', 'authentication', 'options', 'exit-codes'] as const;
export type ReadmeSectionId = (typeof readmeSectionIds)[number];

const beginMarker = (id: ReadmeSectionId): string =>
  `<!-- cli-spec:begin ${id} (generated from @moreflow/sdk-internal/cli-spec; run bun run check:cli-docs --write) -->`;
const endMarker = (id: ReadmeSectionId): string => `<!-- cli-spec:end ${id} -->`;

const code = (text: string): string => `\`${text.replaceAll('|', '\\|')}\``;
const cell = (text: string): string => text.replaceAll('|', '\\|');

function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  return [
    `| ${header.join(' | ')} |`,
    `| ${header.map((title) => '-'.repeat(title.length)).join(' | ')} |`,
    ...rows.map((columns) => `| ${columns.join(' | ')} |`),
  ].join('\n');
}

function renderCommands(): string {
  return table(
    ['Command', 'Meaning'],
    cliSpec.commands.map((command) => [code(command.synopsis), cell(command.summary)])
  );
}

function renderAuthentication(): string {
  const order = cliSpec.credentialPrecedence
    .map((entry) => (entry.startsWith('the ') ? entry : code(entry)))
    .join(', ');
  return [
    table(
      ['Mode', 'Use', 'Meaning'],
      cliSpec.authModes.map((mode) => [cell(mode.name), code(mode.usage), cell(mode.summary)])
    ),
    '',
    `A command uses, in this order: ${order}.`,
  ].join('\n');
}

function renderOptions(): string {
  const rows: string[][] = cliSpec.globalOptions.map((option: CliOptionSpec) => [
    code(option.flag),
    'all',
    cell(option.summary),
  ]);
  for (const command of cliSpec.commands) {
    for (const option of command.options) {
      const subcommand = 'subcommand' in option ? option.subcommand : undefined;
      const scope = subcommand ? code(`${command.name} ${subcommand}`) : code(command.name);
      rows.push([code(option.flag), scope, cell(option.summary)]);
    }
  }
  return table(['Option', 'Applies to', 'Meaning'], rows);
}

function renderExitCodes(): string {
  return table(
    ['Code', 'Meaning'],
    cliSpec.exitCodes.map((exit) => [String(exit.code), cell(exit.meaning)])
  );
}

const renderers: Readonly<Record<ReadmeSectionId, () => string>> = {
  commands: renderCommands,
  authentication: renderAuthentication,
  options: renderOptions,
  'exit-codes': renderExitCodes,
};

/** The generated body of one README section, without its markers. */
export function renderReadmeSection(id: ReadmeSectionId): string {
  return renderers[id]();
}

export interface ReadmeSyncResult {
  /** The README with every section regenerated. */
  readonly content: string;
  /** Sections whose body differs from spec.ts. */
  readonly drifted: readonly ReadmeSectionId[];
  /** Sections whose markers are missing, duplicated or out of order. */
  readonly missing: readonly ReadmeSectionId[];
}

/** Regenerates every marked section of a README and reports which ones drifted. */
export function syncReadme(readme: string): ReadmeSyncResult {
  let content = readme;
  const drifted: ReadmeSectionId[] = [];
  const missing: ReadmeSectionId[] = [];
  for (const id of readmeSectionIds) {
    const begin = beginMarker(id);
    const end = endMarker(id);
    const start = content.indexOf(begin);
    const stop = content.indexOf(end);
    if (
      start === -1 ||
      stop < start ||
      content.indexOf(begin, start + 1) !== -1 ||
      content.indexOf(end, stop + 1) !== -1
    ) {
      missing.push(id);
      continue;
    }
    const current = content.slice(start + begin.length, stop);
    const expected = `\n${renderReadmeSection(id)}\n`;
    if (current !== expected) drifted.push(id);
    content = content.slice(0, start + begin.length) + expected + content.slice(stop);
  }
  return { content, drifted, missing };
}

/** The marker pair that frames one section, for authors adding a section to the README. */
export function readmeSectionMarkers(id: ReadmeSectionId): { readonly begin: string; readonly end: string } {
  return { begin: beginMarker(id), end: endMarker(id) };
}
