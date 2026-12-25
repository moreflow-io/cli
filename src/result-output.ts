import { randomUUID } from 'node:crypto';
import { lstat, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { type CliIo, type ExitCode, exitCodes } from './io.js';
import { CliUsageError } from './usage-error.js';

export type ResultOptions = {
  table: boolean;
  output: string | undefined;
  select: string | undefined;
  /** The columns --table shows without --select, for a command that knows its rows. */
  tableColumns?: readonly string[] | undefined;
};
export type WriteResult = (value: unknown) => Promise<void>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const maxDefaultColumns = 8;

function columnsOf(rows: readonly Record<string, unknown>[]): string[] {
  return [...new Set(rows.flatMap((row) => Object.keys(row)))];
}

/** The columns a person can read in a terminal: plain values some row has, without references to other records. */
function defaultColumns(rows: readonly Record<string, unknown>[], preferred: readonly string[] | undefined): string[] {
  const all = columnsOf(rows);
  if (preferred) return preferred.filter((key) => all.includes(key));
  const readable = all.filter(
    (key) =>
      !/[a-z]Id$/u.test(key) &&
      rows.some((row) => row[key] !== null && row[key] !== undefined) &&
      rows.every((row) => typeof row[key] !== 'object' || row[key] === null)
  );
  return (readable.length ? readable : all).slice(0, maxDefaultColumns);
}

function renderTable(rows: readonly Record<string, unknown>[], keys: readonly string[]): string {
  if (!rows.length) return '(no rows)';
  if (!keys.length) return '(no columns)';
  const cell = (value: unknown) =>
    typeof value === 'string' ? JSON.stringify(value).slice(1, -1) : JSON.stringify(value);
  const lines = [
    keys.map(cell),
    ...rows.map((row) => keys.map((key) => (Object.hasOwn(row, key) ? cell(row[key]) : ''))),
  ];
  const widths = keys.map((_, i) => Math.max(...lines.map((line) => (line[i] ?? '').length)));
  return lines
    .map((line) =>
      line
        .map((value, i) => value.padEnd(widths[i] ?? 0))
        .join('  ')
        .trimEnd()
    )
    .join('\n');
}

/** Projects each item to the selected fields and remembers which fields no item had. */
function selection(select: string | undefined, help: string) {
  const missing = new Set<string>();
  if (select === undefined) return { project: (value: unknown) => value, missing };
  const paths = select.split(',').map((field) => field.split('.'));
  for (const path of paths) {
    for (const key of path) {
      if (!/^[a-zA-Z_][\w-]*$/u.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) {
        throw new CliUsageError('Use comma-separated field names for --select, e.g. id,address.city.', help);
      }
    }
  }
  let projected = false;
  const project = (value: unknown) => {
    if (!record(value)) return value;
    const result: Record<string, unknown> = {};
    for (const path of paths) {
      let source: unknown = value;
      for (const key of path) {
        if (!record(source) || !Object.hasOwn(source, key)) {
          source = undefined;
          break;
        }
        source = source[key];
      }
      const field = path.join('.');
      if (source === undefined) {
        if (!projected) missing.add(field);
        continue;
      }
      missing.delete(field);
      let target = result;
      for (const key of path.slice(0, -1)) {
        const child = target[key];
        if (Object.hasOwn(target, key) && record(child)) target = child;
        else {
          const nested = {};
          target[key] = nested;
          target = nested;
        }
      }
      const leaf = path.at(-1);
      if (leaf !== undefined) target[leaf] = source;
    }
    projected = true;
    return result;
  };
  return { project, missing };
}

/** An API may leave an optional field out, so this is a notice and never a failure. */
function noticeMissingFields(io: CliIo, missing: ReadonlySet<string>) {
  if (missing.size === 0) return;
  const fields = [...missing];
  io.err({
    type: 'notice',
    code: 'SELECT_FIELD_MISSING',
    message: `No returned item has ${fields.join(', ')}. Check the --select names against the output without --select.`,
    fields,
  });
}

function writeTable(
  io: CliIo,
  rows: readonly Record<string, unknown>[],
  { select, tableColumns }: Pick<ResultOptions, 'select' | 'tableColumns'>
) {
  const all = columnsOf(rows);
  const shown = select === undefined ? defaultColumns(rows, tableColumns) : all;
  io.out(renderTable(rows, shown));
  const hidden = all.filter((key) => !shown.includes(key));
  if (hidden.length === 0) return;
  io.err({
    type: 'notice',
    code: 'TABLE_COLUMNS_HIDDEN',
    message: `Showing ${shown.length} of ${all.length} columns. Choose columns with --select, or omit --table for every field.`,
    hidden,
  });
}

async function outputFile(path: string, help: string) {
  if (!path.trim() || path.endsWith(sep) || path.endsWith('/'))
    throw new CliUsageError('--output requires a file path.', help);
  try {
    const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing && !existing.isFile()) throw new Error('Expected a regular file.');
    const temporary = join(dirname(path), `.moreflow-${randomUUID()}.tmp`);
    return { temporary, file: await open(temporary, 'wx', 0o600) };
  } catch (error) {
    throw new CliUsageError(`Cannot open --output ${path}: ${String(error)}`, help);
  }
}

/** Open before the request, then publish only after the last successful write and close. */
export async function withResultOutput(
  io: CliIo,
  { select, output, all, table, tableColumns }: ResultOptions & { all: boolean },
  help: string,
  run: (write: WriteResult) => Promise<ExitCode>
): Promise<ExitCode> {
  const { project, missing } = selection(select, help);
  const sink = output === undefined ? undefined : await outputFile(output, help);
  const rows: Record<string, unknown>[] = [];
  let items = 0;
  let bytes = 0;
  let published = false;
  try {
    const status = await run(async (value) => {
      if (table) {
        const list = all ? [value] : record(value) ? value.items : undefined;
        if (!Array.isArray(list) || !list.every(record)) {
          throw new CliUsageError('--table requires a response with an items array of objects.', help);
        }
        if (rows.length + list.length > 1000) {
          throw new CliUsageError(
            '--table supports up to 1,000 rows. Limit the page or use --all --max-items 1000.',
            help
          );
        }
        for (const item of list) rows.push(project(item) as Record<string, unknown>);
        return;
      }
      const page =
        !all && record(value) && Object.hasOwn(value, 'nextCursor') && Array.isArray(value.items)
          ? value.items
          : undefined;
      const line = JSON.stringify(
        page && record(value) ? { ...value, items: page.map(project) } : project(value ?? null)
      );
      items += page?.length ?? 1;
      if (!sink) return io.out(line);
      await sink.file.writeFile(line + '\n');
      bytes += Buffer.byteLength(line) + 1;
    });
    if (table && status === exitCodes.ok) writeTable(io, rows, { select, tableColumns });
    if (sink && output !== undefined && status === exitCodes.ok) {
      await sink.file.close();
      await rename(sink.temporary, output);
      published = true;
      io.out(JSON.stringify({ output, items, bytes }));
    }
    if (status === exitCodes.ok) noticeMissingFields(io, missing);
    return status;
  } finally {
    if (sink && !published) {
      await sink.file.close().catch(() => undefined);
      await unlink(sink.temporary).catch(() => undefined);
    }
  }
}
