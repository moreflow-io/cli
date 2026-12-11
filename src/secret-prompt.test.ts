// @vitest-environment node
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptCancelledError, promptSecret, type Terminal } from './secret-prompt';

function fakeTerminal() {
  const input = Object.assign(new PassThrough(), { setRawMode: vi.fn() });
  const written: string[] = [];
  const close = vi.fn();
  const terminal: Terminal = { input, output: { write: (text: string) => written.push(text) }, close };
  return { terminal, input, written, close };
}

describe('promptSecret', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks on the controlling terminal, never on stderr, and closes it after the secret', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { terminal, input, written, close } = fakeTerminal();

    const secret = promptSecret('Moreflow API token: ', () => terminal);
    input.write('mfo_x\u007fy\r');

    await expect(secret).resolves.toBe('mfo_y');
    expect(written).toEqual(['Moreflow API token: ', '\n']);
    expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
    expect(close).toHaveBeenCalledOnce();
    expect(stderr).not.toHaveBeenCalled();
  });

  it('rejects on Ctrl-C and still closes the terminal', async () => {
    const { terminal, input, close } = fakeTerminal();
    const secret = promptSecret('Token: ', () => terminal);
    input.write('ab\u0003');
    await expect(secret).rejects.toBeInstanceOf(PromptCancelledError);
    expect(close).toHaveBeenCalledOnce();
    expect(input.listenerCount('data')).toBe(0);
  });

  it('rejects on a terminal read error and closes the terminal', async () => {
    const { terminal, input, close } = fakeTerminal();
    const secret = promptSecret('Token: ', () => terminal);
    input.emit('error', new Error('EIO'));
    await expect(secret).rejects.toThrow('EIO');
    expect(close).toHaveBeenCalledOnce();
  });

  it('says to pipe the secret in when there is no terminal to open', async () => {
    await expect(
      promptSecret('Token: ', () => {
        throw new Error('ENXIO');
      })
    ).rejects.toThrow('Pipe it in on stdin instead.');
  });
});
