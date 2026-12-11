import { describe, expect, it } from 'vitest';
import type { CliIo } from './io';
import { OperationsApi } from './operations-api';

function apiWithRecordedKeys() {
  const keys: Array<string | null> = [];
  const unused = () => {
    throw new Error('not used by operation calls');
  };
  const io: CliIo = {
    env: {},
    fetch: async (input, init) => {
      keys.push(new Request(input, init).headers.get('idempotency-key'));
      return new Response(JSON.stringify({ items: [], nextCursor: null }), { headers: { 'content-type': 'application/json' } });
    },
    out: unused,
    err: unused,
    readStdin: unused,
    readFile: unused,
    writePrivateFile: unused,
    withFileLock: unused,
    openBrowser: unused,
    listenForCallback: unused,
    homeDir: '/home/tester',
    platform: 'linux',
    stdinIsTerminal: false,
    promptSecret: unused,
    now: () => 0,
    sleep: async () => undefined
  };
  const api = new OperationsApi(
    io,
    { baseUrl: 'http://localhost:4010', token: 'fixture-token', profile: undefined, tokenSource: 'environment' },
    { cliVersion: '1.2.3' }
  );
  return { api, keys };
}

describe('OperationsApi idempotency keys', () => {
  it('sends a read-only call without a key and an unclassified call with one', async () => {
    const { api, keys } = apiWithRecordedKeys();
    await api.call('operations.caller.get', {}, { readOnly: true });
    await api.call('clients.create', { firstName: 'Ada' });
    expect(keys[0]).toBeNull();
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('keeps the caller key on an unclassified call', async () => {
    const { api, keys } = apiWithRecordedKeys();
    await api.call('clients.create', {}, { idempotencyKey: 'key-1' });
    expect(keys).toEqual(['key-1']);
  });
});
