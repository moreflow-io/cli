import type { FetchLike } from '@moreflow/api/transport';
import type { StderrEvent } from './stderr-events.js';

/**
 * Everything the CLI touches outside its own process memory. The binary binds
 * it to the real process; tests bind it to buffers and a fake fetch.
 */
export interface CliIo {
  env: Readonly<Record<string, string | undefined>>;
  fetch: FetchLike;
  /** Writes one line to stdout: command results only. */
  out(line: string): void;
  /** Writes one NDJSON line to stderr: a notice, or the error that ends a failed command. */
  err(event: StderrEvent): void;
  /** Reads all of stdin; called only when a command names `-` as its input. */
  readStdin(): Promise<string>;
  /** Reads one UTF-8 file. */
  readFile(path: string): Promise<string>;
  /** POSIX mode bits, or undefined for a missing file. */
  fileMode(path: string): Promise<number | undefined>;
  /** Creates the parent directory and replaces a file atomically with one that only its owner can read. */
  writePrivateFile(path: string, content: string): Promise<void>;
  /** Runs `action` while this process alone holds the lock of `path`. */
  withFileLock<Result>(path: string, action: () => Promise<Result>): Promise<Result>;
  /** Opens a URL in the person's browser; does nothing when there is none. */
  openBrowser(url: string): Promise<void>;
  /** Listens on a loopback port for the redirect that ends a browser login. */
  listenForCallback(expectedState: string): Promise<LoopbackCallback>;
  homeDir: string;
  platform: string;
  /** True when a person is typing at the terminal, so a secret can be asked for. */
  stdinIsTerminal: boolean;
  /** Asks for a secret on the controlling terminal (never stderr) without echoing it. */
  promptSecret(question: string): Promise<string>;
  /** Starts the lookup of the latest CLI version in a process that outlives this one; never throws. */
  startUpdateLookup(): void;
  /** The current time in epoch milliseconds. */
  now(): number;
  /** Resolves after `ms` milliseconds; tests resolve it at once. */
  sleep(ms: number): Promise<void>;
}

/** A loopback listener for one browser login. */
export type LoopbackCallback = {
  /** The redirect URI to send the browser back to, with the port this listener holds. */
  redirectUri: string;
  /** The query of the redirect, once it arrives. */
  received: Promise<URLSearchParams>;
  close(): Promise<void>;
};

/** Process exit codes; every API error category has its own. */
export const exitCodes = {
  ok: 0,
  internal: 1,
  usage: 2,
  unauthenticated: 3,
  permissionDenied: 4,
  notFound: 5,
  invalidArgument: 6,
  failedPrecondition: 7,
  conflict: 8,
  resourceExhausted: 9,
  unavailable: 10,
} as const;

export type ExitCode = (typeof exitCodes)[keyof typeof exitCodes];
