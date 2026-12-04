/**
 * Asks for a secret on the terminal without echoing it. The question goes to
 * stderr, so stdout stays the command's result.
 */
export function promptSecret(question: string): Promise<string> {
  const { stdin, stderr } = process;
  return new Promise((resolve, reject) => {
    let secret = '';
    const finish = (result: () => void) => {
      stdin.setRawMode?.(false);
      stdin.pause();
      stdin.off('data', onData);
      stderr.write('\n');
      result();
    };
    const onData = (chunk: Buffer) => {
      for (const character of chunk.toString('utf8')) {
        if (character === '\r' || character === '\n') return finish(() => resolve(secret));
        // Ctrl-C and Ctrl-D: raw mode delivers them as input instead of a signal.
        if (character === '\u0003' || character === '\u0004') return finish(() => reject(new Error('Cancelled.')));
        if (character === '\u007f' || character === '\b') secret = secret.slice(0, -1);
        else secret += character;
      }
    };
    stderr.write(question);
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}
