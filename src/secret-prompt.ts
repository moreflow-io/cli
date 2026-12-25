import { closeSync, openSync } from 'node:fs';
import { ReadStream, WriteStream } from 'node:tty';

/** The controlling terminal, opened apart from stdin and stderr. */
export type Terminal = {
  input: NodeJS.ReadableStream & { setRawMode?(mode: boolean): unknown };
  output: { write(text: string): unknown };
  close(): void;
};

/**
 * Opens the controlling terminal: `/dev/tty`, or `CONIN$`/`CONOUT$` on Windows.
 * stderr stays NDJSON and stdout stays the command's result.
 */
export function openControllingTerminal(platform: string = process.platform): Terminal {
  const windows = platform === 'win32';
  const inputFd = openSync(windows ? 'CONIN$' : '/dev/tty', 'r');
  let outputFd: number;
  try {
    outputFd = openSync(windows ? 'CONOUT$' : '/dev/tty', 'w');
  } catch (error) {
    closeSync(inputFd);
    throw error;
  }
  let input: ReadStream | undefined;
  let output: WriteStream | undefined;
  try {
    input = new ReadStream(inputFd);
    output = new WriteStream(outputFd);
  } catch (error) {
    if (input) input.destroy();
    else closeSync(inputFd);
    if (output) output.destroy();
    else closeSync(outputFd);
    throw error;
  }
  const ttyInput = input;
  const ttyOutput = output;
  return {
    input: ttyInput,
    output: ttyOutput,
    close: () => {
      ttyInput.destroy();
      ttyOutput.destroy();
    },
  };
}

/** The person cancelled a secret prompt (Ctrl-C or Ctrl-D): nothing was sent. */
export class PromptCancelledError extends Error {
  constructor() {
    super('The prompt was cancelled; nothing was sent.');
    this.name = 'PromptCancelledError';
  }
}

/** Asks for a secret on the controlling terminal without echoing it. */
export function promptSecret(
  question: string,
  openTerminal: () => Terminal = openControllingTerminal
): Promise<string> {
  return new Promise((resolve, reject) => {
    let terminal: Terminal;
    try {
      terminal = openTerminal();
    } catch (cause) {
      reject(new Error('No terminal is available to type the secret. Pipe it in on stdin instead.', { cause }));
      return;
    }
    const { input, output } = terminal;
    let secret = '';
    const finish = (result: () => void) => {
      input.off('data', onData);
      input.off('error', onError);
      try {
        input.setRawMode?.(false);
        output.write('\n');
      } finally {
        terminal.close();
        result();
      }
    };
    const onError = (error: Error) => finish(() => reject(error));
    const onData = (chunk: Buffer | string) => {
      for (const character of chunk.toString()) {
        if (character === '\r' || character === '\n') return finish(() => resolve(secret));
        // Ctrl-C and Ctrl-D: raw mode delivers them as input instead of a signal.
        if (character === '\u0003' || character === '\u0004') return finish(() => reject(new PromptCancelledError()));
        if (character === '\u007f' || character === '\b') secret = secret.slice(0, -1);
        else secret += character;
      }
    };
    try {
      output.write(question);
      input.setRawMode?.(true);
      input.on('error', onError);
      input.on('data', onData);
      input.resume();
    } catch (error) {
      finish(() => reject(error));
    }
  });
}
