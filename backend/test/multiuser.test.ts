// Multi-user (invited testers): each user's data must stay theirs. See src/users.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { monthUsage } from '../src/ai';
import { encryptString, hashPasscode } from '../src/crypto';
import { _resetGoogleCache, getAccessToken, KV_KEYS } from '../src/google';
import { _resetSchemaCheck, handle, runCron } from '../src/index';
import { _resetRateLimit } from '../src/lockout';
import { _resetSessionCache } from '../src/session';
import { timing, type Sheets } from '../src/sheets';
import { requireShortcutKey } from '../src/shortcuts';
import { scopeEnv, type User } from '../src/users';
import { FakeGoogle, makeEnv, req } from './helpers';

const OWNER_PASS = 'owner-passcode-1';
const SAM_PASS = 'sam-passcode-1';
let env: ReturnType<typeof makeEnv>;
let google: FakeGoogle;

// Global (unscoped) keys a tester's actions may write. Everything else of theirs must sit under "u:<id>:".
const GLOBAL_OK = [/^user:/, /^lock:/, /^skey:/, /^push:last:/];

async function addUser(id: string, passcode: string, extra: Partial<User> = {}): Promise<void> {
  const u: User = { id, name: id[0]!.toUpperCase() + id.slice(1), passcode_hash: await hashPasscode(passcode, 1000), ai_cap_usd: 1, tz: 'America/New_York', created: '2026-12-08T00:00:00Z', ...extra };
  await env.PLATES_KV.put(`user:${id}`, JSON.stringify(u));
}

async function login(body: Record<string, string>, ip = '1.2.3.4') {
  const res = await handle(req('POST', '/auth/login', { body, ip }), env);
  return { status: res.status, body: (await res.json()) as any };
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await handle(req(method, path, { token, body }), env);
  return { status: res.status, body: (await res.json()) as any };
}

async function connectAndSetUp(token: string): Promise<string> {
  const start = await call('POST', '/oauth/google/start', token);
  const state = new URL(start.body.url).searchParams.get('state')!;
  const cb = await handle(req('GET', `/oauth/google/callback?code=good-code&state=${encodeURIComponent(state)}`, { origin: null }), env);
  expect(cb.headers.get('Location')).toContain('google=connected');
  const setup = await call('POST', '/sheet/setup', token, {});
  expect(setup.status).toBe(200);
  return setup.body.spreadsheet_id;
}

beforeEach(async () => {
  env = makeEnv({ PASSCODE_HASH: await hashPasscode(OWNER_PASS, 1000) });
  google = new FakeGoogle();
  google.install();
  _resetGoogleCache(); _resetRateLimit(); _resetSchemaCheck(); _resetSessionCache();
  timing.sleep = async () => {};
  await addUser('sam', SAM_PASS);
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('logins', () => {
  it('owner logs in with no name, a tester with name + passcode', async () => {
    const owner = await login({ passcode: OWNER_PASS });
    expect(owner.status).toBe(200);
    expect(owner.body.user).toMatchObject({ id: 'owner', name: null, tz: 'America/Chicago' });
    const sam = await login({ name: 'Sam', passcode: SAM_PASS });
    expect(sam.status).toBe(200);
    expect(sam.body.user).toMatchObject({ id: 'sam', name: 'Sam', tz: 'America/New_York' });
    const me = await call('GET', '/auth/check', sam.body.token);
    expect(me.body.user).toMatchObject({ id: 'sam', owner: false, tz: 'America/New_York' });
  });

  it('rejects a wrong passcode, an unknown name, and the owner passcode under a tester name', async () => {
    expect((await login({ name: 'sam', passcode: 'nope-nope-1' })).status).toBe(401);
    expect((await login({ name: 'nobody', passcode: SAM_PASS }, '5.6.7.8')).status).toBe(401);
    expect((await login({ name: 'sam', passcode: OWNER_PASS }, '9.9.9.9')).status).toBe(401);
    expect((await login({ passcode: SAM_PASS }, '9.9.9.8')).status).toBe(401); // tester passcode, no name
  });

  it('a disabled or removed tester is signed out at once', async () => {
    const { token } = (await login({ name: 'sam', passcode: SAM_PASS })).body;
    expect((await call('GET', '/auth/check', token)).status).toBe(200);
    await addUser('sam', SAM_PASS, { disabled: true });
    expect((await call('GET', '/auth/check', token)).status).toBe(401);
    expect((await login({ name: 'sam', passcode: SAM_PASS })).status).toBe(401);
    await env.PLATES_KV.delete('user:sam');
    expect((await call('GET', '/auth/check', token)).status).toBe(401);
  });

  it("a tester's \"sign out other devices\" doesn't sign out the owner", async () => {
    const owner = (await login({ passcode: OWNER_PASS })).body.token;
    const sam = (await login({ name: 'sam', passcode: SAM_PASS })).body.token;
    vi.useFakeTimers({ now: Date.now() + 5000, toFake: ['Date'] });
    try {
      const fresh = await call('POST', '/auth/logout-others', sam);
      expect(fresh.status).toBe(200);
      expect((await call('GET', '/auth/check', sam)).status).toBe(401);
      expect((await call('GET', '/auth/check', fresh.body.token)).status).toBe(200);
      expect((await call('GET', '/auth/check', owner)).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('data stays separate', () => {
  it('each user gets their own Google connection and Sheet', async () => {
    const owner = (await login({ passcode: OWNER_PASS })).body.token;
    const sam = (await login({ name: 'sam', passcode: SAM_PASS })).body.token;
    const ownerSheet = await connectAndSetUp(owner);
    // Sam isn't connected just because the owner is.
    expect((await call('GET', '/status', sam)).body.google.connected).toBe(false);
    const samSheet = await connectAndSetUp(sam);
    expect(samSheet).not.toBe(ownerSheet);
    expect(await env.PLATES_KV.get(KV_KEYS.spreadsheetId)).toBe(ownerSheet);
    expect(await env.PLATES_KV.get(`u:sam:${KV_KEYS.spreadsheetId}`)).toBe(samSheet);

    const add = await call('POST', '/sheet/append', sam, { tab: 'Weights', rows: [{ date: '2026-12-08', time: '08:00', weight_lb: 150 }] });
    expect(add.status).toBe(200);
    const mine = await call('POST', '/sheet/read', sam, { tabs: ['Weights'] });
    const theirs = await call('POST', '/sheet/read', owner, { tabs: ['Weights'] });
    expect(mine.body.data.Weights).toHaveLength(1);
    expect(theirs.body.data.Weights).toHaveLength(0);
  });

  it("a tester's own settings, keys and subscriptions never land in the owner's (unprefixed) keys", async () => {
    const sam = (await login({ name: 'sam', passcode: SAM_PASS })).body.token;
    const before = new Set(env.PLATES_KV.store.keys());
    await connectAndSetUp(sam);
    await call('POST', '/shortcut-key', sam);
    await call('POST', '/push/subscribe', sam, { endpoint: 'https://fcm.googleapis.com/fcm/send/abc' });
    await call('POST', '/push/weigh', sam, { on: true, time: '08:00' });
    await call('POST', '/auth/logout-others', sam);
    const added = [...env.PLATES_KV.store.keys()].filter((k) => !before.has(k));
    expect(added.length).toBeGreaterThan(4);
    const stray = added.filter((k) => !k.startsWith('u:sam:') && !GLOBAL_OK.some((re) => re.test(k)));
    expect(stray).toEqual([]);
    expect((await call('GET', '/push/weigh', (await login({ passcode: OWNER_PASS })).body.token)).body.on).toBe(false);
  });

  it('a Shortcuts key works only for the user who made it', async () => {
    const owner = (await login({ passcode: OWNER_PASS })).body.token;
    const sam = (await login({ name: 'sam', passcode: SAM_PASS })).body.token;
    const ownerKey = (await call('POST', '/shortcut-key', owner)).body.key;
    const samKey = (await call('POST', '/shortcut-key', sam)).body.key;
    const asKey = (k: string) => new Request('https://x/shortcut/summary', { headers: { Authorization: `Bearer ${k}` } });
    expect(await requireShortcutKey(asKey(ownerKey), env.PLATES_KV)).toBe('owner');
    expect(await requireShortcutKey(asKey(samKey), env.PLATES_KV)).toBe('sam');
    await call('POST', '/shortcut-key/revoke', sam);
    await expect(requireShortcutKey(asKey(samKey), env.PLATES_KV)).rejects.toThrow(/revoked/);
    expect(await requireShortcutKey(asKey(ownerKey), env.PLATES_KV)).toBe('owner');
  });

  it("Google access tokens cached in memory aren't shared between users", async () => {
    const at = Date.now();
    const put = async (prefix: string, token: string) =>
      env.PLATES_KV.put(`${prefix}${KV_KEYS.access}`, await encryptString(env.TOKEN_ENC_KEY!, JSON.stringify({ token, exp: at + 3_600_000 })));
    await put('', 'owner-token');
    await put('u:sam:', 'sam-token');
    expect(await getAccessToken(scopeEnv(env, 'owner'), at)).toBe('owner-token');
    expect(await getAccessToken(scopeEnv(env, 'sam'), at)).toBe('sam-token');
    expect(await getAccessToken(scopeEnv(env, 'owner'), at)).toBe('owner-token');
  });
});

describe('AI cap for testers', () => {
  const fakeSheets = (sheetSpend: number, capSetting: string) => ({
    readTabs: async () => ({ AIUsage: { rows: sheetSpend ? [{ data: { date: new Date().toISOString().slice(0, 10), cost_usd: sheetSpend } }] : [] } }),
    readSettings: async () => ({ ai_monthly_cap_usd: capSetting }),
  }) as unknown as Sheets;

  it('uses the server-side cap and spend; deleting AIUsage rows or raising the Settings cap doesn\'t help', async () => {
    const sam = scopeEnv(env, 'sam');
    const month = new Date().toISOString().slice(0, 7);
    await sam.PLATES_KV.put(`ai:spend:${month}`, '0.9');
    const u = await monthUsage(fakeSheets(0, '50'), Date.now(), sam);
    expect(u).toMatchObject({ total: 0.9, cap: 1, server_cap: true });
    // A lower cap in their own Settings still wins.
    expect(await monthUsage(fakeSheets(0, '0.5'), Date.now(), sam)).toMatchObject({ cap: 0.5, server_cap: false });
  });

  it('the owner has no server-side cap', async () => {
    expect(await monthUsage(fakeSheets(0.2, '5'), Date.now(), scopeEnv(env, 'owner'))).toMatchObject({ total: 0.2, cap: 5, server_cap: false });
  });
});

describe('crons', () => {
  it('run once per enabled user, each with their own reminder', async () => {
    await addUser('kim', 'kim-passcode-1', { disabled: true });
    const kv = env.PLATES_KV;
    const reads: string[] = [];
    const get = kv.get.bind(kv);
    kv.get = (async (k: string, t?: 'text' | 'arrayBuffer') => { reads.push(k); return get(k, t); }) as typeof kv.get;
    await runCron({ cron: '*/15 * * * *', scheduledTime: Date.now() }, env);
    expect(reads).toContain('remind:weigh');
    expect(reads).toContain('u:sam:remind:weigh');
    expect(reads.some((k) => k.startsWith('u:kim:'))).toBe(false);
  });
});
