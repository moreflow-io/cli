#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './browser-opener.js';
import { runCli } from './cli.js';
import { withFileLock } from './file-lock.js';
import type { CliIo } from './io.js';
import { listenForCallback } from './loopback-listener.js';
import { promptSecret } from './secret-prompt.js';
import { formatStderrEvent } from './stderr-events.js';
import { lookUpLatestVersion, updateLookupArgument } from './update-notice.js';

/** Read from the installed package, so a release never has to rebuild the binary for its version. */
function packageVersion(): string {
  const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const version = (manifest as { version?: unknown }).version;
  return typeof version === 'string' ? version : '0.0.0';
}

async function writePrivateFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Written beside the target and renamed over it, so a reader never sees half a file
  // and the new file always has the private mode.
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, path);
}

/** Detached and without shared pipes, so neither this command nor a reader of its output waits for it. */
function startUpdateLookup(): void {
  const lookup = spawn(process.execPath, [fileURLToPath(import.meta.url), updateLookupArgument], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  lookup.on('error', () => undefined);
  lookup.unref();
}

// A reader that stops early (`moreflow … | head`) closes the pipe: that is not a failure.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

const io: CliIo = {
  env: process.env,
  fetch: globalThis.fetch,
  out: (line) => void process.stdout.write(`${line}\n`),
  err: (event) => void process.stderr.write(`${formatStderrEvent(event)}\n`),
  readStdin: () => text(process.stdin),
  fileMode: async (path) => {
    try {
      return (await stat(path)).mode & 0o7777;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    }
  },
  readFile: (path) => readFile(path, 'utf8'),
  writePrivateFile,
  withFileLock,
  openBrowser,
  listenForCallback,
  homeDir: homedir(),
  platform: process.platform,
  stdinIsTerminal: process.stdin.isTTY === true,
  promptSecret: (question) => promptSecret(question),
  startUpdateLookup,
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

if (process.argv[2] === updateLookupArgument) {
  // Nobody reads this process: a registry that cannot be reached is asked again the next day.
  await lookUpLatestVersion(io, globalThis.fetch, AbortSignal.timeout(10_000)).catch(() => undefined);
} else {
  process.exitCode = await runCli(process.argv.slice(2), io, packageVersion());
}
