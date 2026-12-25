import { cliSpec } from '@moreflow/sdk-internal/cli-spec';
import { isRecord } from '@moreflow/sdk-internal/values';
import type { CliIo } from './io.js';
import { profileStorePath } from './profiles.js';

const dayMs = 24 * 60 * 60 * 1000;

/** The argument the CLI starts itself with to look up the latest version in a process of its own. */
export const updateLookupArgument = '__look-up-latest-version';

/** What the CLI remembers between commands, in `update-check.json` beside the profiles. Times are epoch milliseconds. */
type UpdateState = { checkedAt?: number; notifiedAt?: number; latest?: string };
type UpdateStateIo = Pick<CliIo, 'env' | 'homeDir' | 'platform' | 'fileMode' | 'readFile' | 'writePrivateFile'>;

function updateStatePath(io: UpdateStateIo): string {
  return profileStorePath(io).replace(/config\.json$/u, 'update-check.json');
}

async function loadState(io: UpdateStateIo): Promise<UpdateState> {
  const path = updateStatePath(io);
  if ((await io.fileMode(path)) === undefined) return {};
  try {
    const saved: unknown = JSON.parse(await io.readFile(path));
    if (!isRecord(saved)) return {};
    return {
      ...(typeof saved.checkedAt === 'number' ? { checkedAt: saved.checkedAt } : {}),
      ...(typeof saved.notifiedAt === 'number' ? { notifiedAt: saved.notifiedAt } : {}),
      ...(typeof saved.latest === 'string' ? { latest: saved.latest } : {}),
    };
  } catch {
    return {};
  }
}

function saveState(io: UpdateStateIo, state: UpdateState): Promise<void> {
  return io.writePrivateFile(updateStatePath(io), JSON.stringify(state));
}

function releaseParts(version: string | undefined): number[] | undefined {
  return /^\d+\.\d+\.\d+$/u.test(version ?? '') ? version?.split('.').map(Number) : undefined;
}

/** True when `latest` is a later release than `current`; false when either is not a plain x.y.z release. */
function isNewerRelease(latest: string | undefined, current: string): boolean {
  const [next, installed] = [releaseParts(latest), releaseParts(current)];
  if (!next || !installed) return false;
  const changed = next.findIndex((part, index) => part !== installed[index]);
  return changed !== -1 && (next[changed] ?? 0) > (installed[changed] ?? 0);
}

/** A time in the future comes from a changed clock and counts as due. */
function isDue(last: number | undefined, now: number): boolean {
  const age = now - (last ?? Number.NEGATIVE_INFINITY);
  return age < 0 || age >= dayMs;
}

/** Saves the newest version npm lists. The request carries nothing about the user or their account. */
export async function lookUpLatestVersion(
  io: UpdateStateIo,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<void> {
  const response = await fetchImpl(`https://registry.npmjs.org/${cliSpec.packageName}/latest`, { signal });
  if (!response.ok) return;
  const { version } = (await response.json()) as { version?: unknown };
  if (typeof version !== 'string' || !releaseParts(version)) return;
  await saveState(io, { ...(await loadState(io)), latest: version });
}

/**
 * Runs after a command that called the API, before its error line if it failed. At most once a day it names a newer
 * version an earlier lookup found, and starts the next lookup in a process of its own, so no command waits for npm.
 */
export async function noticeNewerVersion(io: CliIo, cliVersion: string): Promise<void> {
  if (io.env.CI?.trim() || io.env.MOREFLOW_NO_UPDATE_CHECK?.trim()) return;
  const now = io.now();
  const state = await loadState(io);
  const checks = isDue(state.checkedAt, now);
  const notifies = isNewerRelease(state.latest, cliVersion) && isDue(state.notifiedAt, now);
  if (!checks && !notifies) return;
  try {
    // Saved first: without a record, the lookup and the notice would repeat on every command.
    await saveState(io, { ...state, ...(checks ? { checkedAt: now } : {}), ...(notifies ? { notifiedAt: now } : {}) });
  } catch {
    return;
  }
  if (checks) io.startUpdateLookup();
  if (!notifies) return;
  io.err({
    type: 'notice',
    code: 'UPDATE_AVAILABLE',
    message: `${cliSpec.packageName} ${state.latest} is available (this is ${cliVersion}). Update with npm install -g ${cliSpec.packageName}@latest, or run npx ${cliSpec.packageName}@latest. Set MOREFLOW_NO_UPDATE_CHECK=1 to turn this check off.`,
    currentVersion: cliVersion,
    latestVersion: state.latest,
  });
}
