// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { harness, json } from './cli-harness.test-support';
import { apiTokenCaller } from './meta-operation-fixtures.test-support';

describe('login modes and default accounts', () => {
  const storePath = '/home/tester/.config/moreflow/config.json';
  const noEnvironmentToken = { MOREFLOW_API_TOKEN: '', MOREFLOW_API_BASE_URL: '' };
  const caller = apiTokenCaller;
  const partnerProfiles = JSON.stringify({
    version: 1,
    activeProfile: 'partner',
    profiles: {
      partner: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_partnerabcd', account: '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a' },
      plain: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_plainabcdef' }
    }
  });
  const saved = (cli: ReturnType<typeof harness>) =>
    JSON.parse(cli.files.get(storePath) ?? '') as { activeProfile: string; profiles: Record<string, Record<string, unknown>> };
  const accountHeaders = (cli: ReturnType<typeof harness>) => cli.requests.map(({ request }) => request.headers.get('x-moreflow-account-id'));

  it('fails fast without a terminal unless --with-token or --no-browser is given', async () => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'mfo_live_abcdefghij' });
    expect(await cli.run('auth', 'login')).toBe(2);
    expect(cli.requests).toEqual([]);
    expect(cli.errorLine().error).toMatchObject({ code: 'CLI_USAGE', message: expect.stringContaining('--with-token') });
    expect(cli.errorLine().error.message).toContain('--no-browser');
  });

  it('verifies the login against --account before saving it as the profile default', async () => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'mfo_live_abcdefghij' });
    expect(await cli.run('auth', 'login', '--with-token', '--account', '6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('https://api.moreflow.io/operations/operations.caller.get');
    expect(accountHeaders(cli)).toEqual(['6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b']);
    expect(JSON.parse(cli.out[0] ?? '')).toMatchObject({ profile: 'default', account: '6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b' });
    expect(saved(cli).profiles.default).toEqual({ baseUrl: 'https://api.moreflow.io', token: 'mfo_live_abcdefghij', account: '6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b' });
  });

  it('saves nothing when the credential cannot act in --account', async () => {
    const cli = harness(() => json({ error: { code: 'FORBIDDEN', category: 'PERMISSION_DENIED', message: 'No access.' } }, 403), {
      env: noEnvironmentToken,
      stdin: 'mfo_live_abcdefghij'
    });
    expect(await cli.run('auth', 'login', '--with-token', '--account', '7c3f5e9a-4d6b-4a8c-9e0f-3b2a4f5e6d7c')).not.toBe(0);
    expect(cli.files.has(storePath)).toBe(false);
  });

  it('keeps the saved API and default account when a profile logs in again', async () => {
    const devProfiles = JSON.stringify({
      version: 1,
      activeProfile: 'dev',
      profiles: { dev: { baseUrl: 'http://localhost:4010', token: 'old-token', account: '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a' } }
    });
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'new-token', files: { [storePath]: devProfiles } });
    expect(await cli.run('auth', 'login', '--with-token', '--profile', 'dev')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('http://localhost:4010/operations/operations.caller.get');
    expect(accountHeaders(cli)).toEqual(['5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a']);
    expect(saved(cli).profiles.dev).toEqual({ baseUrl: 'http://localhost:4010', token: 'new-token', account: '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a' });
  });

  it('replaces the saved API and default account of a re-login only when a flag or MOREFLOW_API_BASE_URL says so', async () => {
    const cli = harness(() => json(caller), {
      env: { ...noEnvironmentToken, MOREFLOW_API_BASE_URL: 'http://localhost:4011' },
      stdin: 'new-token',
      files: { [storePath]: partnerProfiles }
    });
    expect(await cli.run('auth', 'login', '--with-token', '--profile', 'partner', '--clear-account')).toBe(0);
    expect(cli.requests[0]?.request.url).toBe('http://localhost:4011/operations/operations.caller.get');
    expect(accountHeaders(cli)).toEqual([null]);
    expect(saved(cli).profiles.partner).toEqual({ baseUrl: 'http://localhost:4011', token: 'new-token' });
    expect(await cli.run('auth', 'login', '--with-token', '--profile', 'partner', '--account', '7c3f5e9a-4d6b-4a8c-9e0f-3b2a4f5e6d7c')).toBe(0);
    expect(saved(cli).profiles.partner?.account).toBe('7c3f5e9a-4d6b-4a8c-9e0f-3b2a4f5e6d7c');
  });

  it('never logs in over a sandbox trial profile', async () => {
    const withSandbox = JSON.stringify({
      version: 1,
      activeProfile: 'sandbox',
      profiles: {
        sandbox: {
          baseUrl: 'https://api.moreflow.io',
          token: 'mfo_live_sandboxabcd',
          sandbox: {
            kind: 'agent_trial',
            sandboxAccountId: 'acc-trial',
            accountSlug: 'trial',
            locale: 'en',
            expiresAt: '2026-12-06T11:00:00.000Z',
            idleExpiresAt: '2026-12-06T10:00:00.000Z',
            mcpUrl: 'https://api.moreflow.io/mcp'
          }
        }
      }
    });
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'mfo_live_abcdefghij', files: { [storePath]: withSandbox } });
    expect(await cli.run('auth', 'login', '--with-token', '--profile', 'sandbox')).toBe(2);
    expect(cli.errorLine().error).toMatchObject({ code: 'CLI_USAGE', message: expect.stringContaining('holds a sandbox trial') });
    expect(cli.requests).toEqual([]);
    expect(cli.files.get(storePath)).toBe(withSandbox);
  });

  it('refuses a saved default account or MOREFLOW_ACCOUNT_ID that is not an account UUID', async () => {
    const legacy = JSON.stringify({ version: 1, activeProfile: 'partner', profiles: { partner: { baseUrl: 'https://api.moreflow.io', token: 'mfo_live_partnerabcd', account: 'acc_123' } } });
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: { [storePath]: legacy } });
    expect(await cli.run('call', 'clients.list')).toBe(2);
    expect(cli.errorLine().error.message).toContain('auth use partner --clear-account');
    const env = harness(() => json({}), { env: { ...noEnvironmentToken, MOREFLOW_ACCOUNT_ID: 'acc_123' } });
    expect(await env.run('call', 'clients.list')).toBe(2);
    expect(env.errorLine().error.message).toContain('MOREFLOW_ACCOUNT_ID must be an account UUID');
    expect([...cli.requests, ...env.requests]).toEqual([]);
  });

  it('sets, keeps and clears the default account with auth use', async () => {
    const cli = harness(() => json({}), { env: noEnvironmentToken, files: { [storePath]: partnerProfiles } });
    expect(await cli.run('auth', 'use', 'plain', '--account', '8d4a6f0b-5e7c-4b9d-af1a-4c3b5a6f7e8d')).toBe(0);
    expect(JSON.parse(cli.out[0] ?? '')).toEqual({ activeProfile: 'plain', account: '8d4a6f0b-5e7c-4b9d-af1a-4c3b5a6f7e8d' });
    expect(saved(cli).profiles.plain?.account).toBe('8d4a6f0b-5e7c-4b9d-af1a-4c3b5a6f7e8d');
    expect(await cli.run('auth', 'use', 'partner')).toBe(0);
    expect(saved(cli).profiles.partner?.account).toBe('5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a');
    expect(await cli.run('auth', 'use', 'partner', '--clear-account')).toBe(0);
    expect(JSON.parse(cli.out[2] ?? '')).toEqual({ activeProfile: 'partner', account: null });
    expect(saved(cli).profiles.partner).toEqual({ baseUrl: 'https://api.moreflow.io', token: 'mfo_live_partnerabcd' });
    expect(cli.requests).toEqual([]);
  });

  it.each([
    [['auth', 'use', 'partner', '--account', 'a', '--clear-account'], 'either --account or --clear-account'],
    [['auth', 'login', '--with-token', '--account', '6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b', '--clear-account'], 'either --account or --clear-account'],
    [['auth', 'use', 'partner', '--account', ' '], '--account needs an account id'],
    [['auth', 'login', '--with-token', '--account', ''], '--account needs an account id'],
    [['auth', 'use', 'partner', '--account', 'acc_123'], '--account must be an account UUID'],
    [['auth', 'login', '--with-token', '--account', 'acc_123'], '--account must be an account UUID'],
    [['call', 'clients.list', '--account', 'acc_123'], '--account must be an account UUID'],
    [['auth', 'status', '--clear-account'], 'moreflow auth status does not take --clear-account'],
    [['auth', 'logout', '--clear-account'], 'moreflow auth logout does not take --clear-account'],
    [['auth', 'status', '--base-url', 'https://api.moreflow.io'], 'moreflow auth status does not take --base-url'],
    [['auth', 'use', 'plain', '--profile', 'partner', '--base-url', 'https://api.moreflow.io'], 'moreflow auth use does not take --profile, --base-url'],
    [['auth', 'logout', '--account', '6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b', '--base-url', 'https://api.moreflow.io'], 'moreflow auth logout does not take --base-url, --account'],
    [['sandbox', 'status', '--account', '6b2e4d8f-3c5a-4f7b-8d9e-2a1f3e4d5c6b'], 'moreflow sandbox does not take --account'],
    [['call', 'clients.delete', '{"id":"c1"}', '--wait-for-approval', '--approval-token', 't1'], '--approval-token retries an already-approved write']
  ])('refuses %j as a usage error', async (argv, message) => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, stdin: 'mfo_live_abcdefghij', files: { [storePath]: partnerProfiles } });
    expect(await cli.run(...argv)).toBe(2);
    expect(cli.errorLine().error).toMatchObject({ code: 'CLI_USAGE', message: expect.stringContaining(message) });
    expect(cli.files.get(storePath)).toBe(partnerProfiles);
  });

  it('sends --account over MOREFLOW_ACCOUNT_ID over the profile default', async () => {
    const plain = harness(() => json({}), { env: noEnvironmentToken, files: { [storePath]: partnerProfiles } });
    await plain.run('call', 'clients.list');
    await plain.run('call', 'clients.list', '--profile', 'plain');
    await plain.run('call', 'clients.list', '--account', '9e5b7a1c-6f8d-4cae-b2a3-5d4c6b7a8f9e');
    expect(accountHeaders(plain)).toEqual(['5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a', null, '9e5b7a1c-6f8d-4cae-b2a3-5d4c6b7a8f9e']);
    const env = harness(() => json({}), { env: { ...noEnvironmentToken, MOREFLOW_ACCOUNT_ID: 'af6c8b2d-7a9e-4dbf-83b4-6e5d7c8b9a0f' }, files: { [storePath]: partnerProfiles } });
    await env.run('call', 'clients.list');
    await env.run('call', 'clients.list', '--account', '9e5b7a1c-6f8d-4cae-b2a3-5d4c6b7a8f9e');
    expect(accountHeaders(env)).toEqual(['af6c8b2d-7a9e-4dbf-83b4-6e5d7c8b9a0f', '9e5b7a1c-6f8d-4cae-b2a3-5d4c6b7a8f9e']);
  });

  it('never applies a profile default account to MOREFLOW_API_TOKEN, nor repeats it in suggested commands', async () => {
    const cli = harness(() => json({ error: { code: 'NOT_FOUND', category: 'NOT_FOUND', message: 'Missing.', recovery: { operation: 'clients.list', args: {}, requiredFields: ['x'] } } }, 404), {
      env: { MOREFLOW_API_TOKEN: 'mfo_live_fromenvironm', MOREFLOW_API_BASE_URL: '' },
      files: { [storePath]: partnerProfiles }
    });
    await cli.run('call', 'clients.list');
    await cli.run('call', 'clients.list', '--profile', 'partner');
    expect(accountHeaders(cli)).toEqual([null, '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a']);
    expect(cli.errorLine().hint).not.toContain('--account');
  });

  it('prints the saved and effective target account in status and whoami', async () => {
    const cli = harness(() => json(caller), { env: noEnvironmentToken, files: { [storePath]: partnerProfiles } });
    expect(await cli.run('auth', 'status')).toBe(0);
    const status = JSON.parse(cli.out[0] ?? '');
    expect(status.targetAccount).toEqual({ id: '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a', source: 'profile' });
    expect(status.profiles[0]).toMatchObject({ name: 'partner', account: '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a' });
    expect(status.profiles[1]).not.toHaveProperty('account');
    expect(await cli.run('whoami')).toBe(0);
    expect(JSON.parse(cli.out[1] ?? '')).toMatchObject({ profile: 'partner', targetAccount: { id: '5a1d3c7e-2b4f-4e6a-9c8d-1f0e2d3c4b5a', source: 'profile' } });
    expect(await cli.run('whoami', '--account', '9e5b7a1c-6f8d-4cae-b2a3-5d4c6b7a8f9e')).toBe(0);
    expect(JSON.parse(cli.out[2] ?? '').targetAccount).toEqual({ id: '9e5b7a1c-6f8d-4cae-b2a3-5d4c6b7a8f9e', source: 'flag' });
    const env = harness(() => json(caller), {
      env: { MOREFLOW_API_TOKEN: 'mfo_live_fromenvironm', MOREFLOW_API_BASE_URL: '', MOREFLOW_ACCOUNT_ID: 'af6c8b2d-7a9e-4dbf-83b4-6e5d7c8b9a0f' },
      files: { [storePath]: partnerProfiles }
    });
    await env.run('whoami');
    expect(JSON.parse(env.out[0] ?? '')).toMatchObject({ tokenSource: 'environment', targetAccount: { id: 'af6c8b2d-7a9e-4dbf-83b4-6e5d7c8b9a0f', source: 'env' } });
    await env.run('auth', 'status');
    expect(JSON.parse(env.out[1] ?? '').targetAccount).toEqual({ id: 'af6c8b2d-7a9e-4dbf-83b4-6e5d7c8b9a0f', source: 'env' });
  });

  it('does not leak MOREFLOW_ACCOUNT_ID into auth login verification when --account is omitted', async () => {
    const cli = harness(() => json(caller), {
      env: { ...noEnvironmentToken, MOREFLOW_ACCOUNT_ID: 'af6c8b2d-7a9e-4dbf-83b4-6e5d7c8b9a0f' },
      stdin: 'mfo_live_personal1234'
    });
    expect(await cli.run('auth', 'login', '--with-token', '--profile', 'personal')).toBe(0);
    expect(accountHeaders(cli)).toEqual([null]);
    expect(saved(cli).profiles.personal).toEqual({ baseUrl: 'https://api.moreflow.io', token: 'mfo_live_personal1234' });
  });

  it('names the browser login and --with-token in the missing-credential hint', async () => {
    const cli = harness(() => json({ error: { code: 'AUTH_ERROR', category: 'UNAUTHENTICATED', message: 'No token.' } }, 401), { env: noEnvironmentToken });
    expect(await cli.run('call', 'clients.list')).toBe(3);
    const hint = cli.errorLine().hint as string;
    expect(hint).toContain('Run moreflow auth login to sign in through the browser');
    expect(hint).toContain('moreflow auth login --with-token');
    expect(hint).not.toContain('--oauth');
  });
});
