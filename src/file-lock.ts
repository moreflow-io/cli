import { mkdir, open, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

/** A lock older than this was left by a process that died; every holder finishes well within it. */
const staleAfterMs = 30_000;
const giveUpAfterMs = 45_000;

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === code;
}

async function removeIfStale(lockPath: string): Promise<void> {
  const modified = await stat(lockPath).then(
    (entry) => entry.mtimeMs,
    () => undefined
  );
  if (modified !== undefined && Date.now() - modified > staleAfterMs) await unlink(lockPath).catch(() => undefined);
}

/**
 * Runs `action` while this process alone holds `<path>.lock`. Creating the
 * lock file exclusively is atomic, so of several commands started together
 * exactly one proceeds at a time.
 */
export async function withFileLock<Result>(path: string, action: () => Promise<Result>): Promise<Result> {
  const lockPath = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const startedAt = Date.now();
  for (;;) {
    try {
      await (await open(lockPath, 'wx', 0o600)).close();
      break;
    } catch (error) {
      if (!isErrno(error, 'EEXIST')) throw error;
      if (Date.now() - startedAt > giveUpAfterMs)
        throw new Error(`Could not lock ${path}: ${lockPath} is held by another process.`);
      await removeIfStale(lockPath);
      await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 50));
    }
  }
  try {
    return await action();
  } finally {
    await unlink(lockPath).catch(() => undefined);
  }
}
