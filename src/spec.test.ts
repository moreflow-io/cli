import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { commandNames, helpText } from './help.js';
import { exitCodes } from './io.js';
import { readmeSectionIds, readmeSectionMarkers, renderReadmeSection, syncReadme } from './readme-sections.js';
import { cliCommandNames, cliSpec, findCliCommand } from './spec.js';

describe('cli spec', () => {
  it('lists every command once, with usage and a summary', () => {
    expect(cliCommandNames).toEqual(['modules', 'find', 'describe', 'call', 'whoami', 'auth', 'sandbox']);
    expect(new Set(cliCommandNames).size).toBe(cliCommandNames.length);
    for (const command of cliSpec.commands) {
      expect(command.usage.length).toBeGreaterThan(0);
      expect(command.summary).not.toBe('');
      expect(command.usage.every((line) => line.startsWith(`moreflow ${command.name}`))).toBe(true);
    }
  });

  it('declares exactly the exit codes the CLI returns', () => {
    expect(cliSpec.exitCodes.map((exit) => exit.code)).toEqual(Object.values(exitCodes).sort((a, b) => a - b));
  });

  it('finds a command by name and nothing else', () => {
    expect(findCliCommand('call')?.name).toBe('call');
    expect(findCliCommand('nope')).toBeUndefined();
  });
});

describe('help rendering', () => {
  it('exposes the spec command names', () => {
    expect(commandNames).toEqual(cliCommandNames);
  });

  it('renders every command, global option and exit code in the overview', () => {
    const overview = helpText(undefined).replace(/\s+/gu, ' ');
    for (const command of cliSpec.commands.filter((entry) => entry.group === 'operations')) expect(overview).toContain(command.synopsis);
    for (const option of cliSpec.globalOptions) expect(overview).toContain(option.flag);
    for (const exit of cliSpec.exitCodes) expect(overview).toContain(`${exit.code} ${exit.short}`);
    expect(overview).toContain('moreflow auth login --with-token');
    expect(overview).toContain('moreflow sandbox <start|status|end>');
    expect(helpText('unknown')).toBe(helpText(undefined));
  });

  it('renders each command’s usage, options, subcommands and examples', () => {
    for (const command of cliSpec.commands) {
      const text = helpText(command.name).replace(/\s+/gu, ' ');
      for (const line of command.usage) expect(text).toContain(line);
      for (const option of command.options) expect(text).toContain(option.flag);
      for (const subcommand of command.subcommands) expect(text).toContain(subcommand.detail.replace(/\s+/gu, ' '));
      for (const example of command.examples) expect(text).toContain(example.command);
    }
  });

  it('keeps prose lines within 78 columns', () => {
    for (const name of [undefined, ...cliCommandNames]) {
      for (const line of helpText(name).split('\n')) {
        if (!line.trimStart().startsWith('moreflow ')) expect(line.length, line).toBeLessThanOrEqual(78);
      }
    }
  });
});

describe('README sync', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

  it('the committed README matches the spec', () => {
    expect(syncReadme(readme)).toEqual({ content: readme, drifted: [], missing: [] });
  });

  it('reports and repairs a drifted section', () => {
    const tampered = readme.replace('| 5 | Not found |', '| 5 | Gone |');
    const result = syncReadme(tampered);
    expect(result.drifted).toEqual(['exit-codes']);
    expect(result.content).toBe(readme);
  });

  it('reports a section whose markers are missing or repeated', () => {
    const { begin, end } = readmeSectionMarkers('options');
    expect(syncReadme(readme.replace(begin, '')).missing).toEqual(['options']);
    expect(syncReadme(`${readme}\n${begin}\n${end}\n`).missing).toEqual(['options']);
  });

  it('renders every section from the spec', () => {
    for (const id of readmeSectionIds) expect(renderReadmeSection(id)).not.toBe('');
    expect(renderReadmeSection('commands')).toContain('`moreflow auth <login\\|status\\|use\\|logout>`');
    expect(renderReadmeSection('options')).toContain('| `--approval-token <token>` | `call` |');
    expect(renderReadmeSection('commands')).toContain('`moreflow sandbox <start\\|status\\|end>`');
    expect(renderReadmeSection('options')).toContain('| `--locale <de\\|en>` | `sandbox start` |');
  });
});
