// Multi-user (invited testers). The owner keeps the original, unprefixed KV keys, so nothing had to move.
// Each tester's per-user KV keys live under "u:<id>:". Global keys (user records, lockout, the Shortcuts
// key → user map, push "last kind") are written through the raw namespace only.
// Testers are added with scripts/add-user.mjs (docs/testers.md).
import type { Env } from './env';
import { HttpError } from './http';

export const OWNER = 'owner';
export const USER_PREFIX = 'user:';

export interface User {
  id: string; // lowercase name, 2–20 of a–z 0–9 -
  name: string; // display name
  passcode_hash: string; // pbkdf2_sha256$... (same format as PASSCODE_HASH)
  ai_cap_usd: number; // server-side monthly AI cap; the tester can lower it in Settings but not raise it
  tz: string; // IANA time zone, e.g. "America/New_York"
  created: string;
  disabled?: boolean;
}

export const USER_ID_RE = /^[a-z0-9-]{2,20}$/;
export const DEFAULT_TZ = 'America/Chicago';

export function userIdFrom(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-');
}

export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Reads a tester record. Never returns the owner (the owner has no record). */
export async function getUser(kv: KVNamespace, id: string): Promise<User | null> {
  if (!USER_ID_RE.test(id) || id === OWNER) return null;
  const raw = await kv.get(USER_PREFIX + id);
  if (!raw) return null;
  try {
    const u = JSON.parse(raw) as User;
    return u && u.id === id && typeof u.passcode_hash === 'string' ? u : null;
  } catch {
    return null;
  }
}

/** All tester ids (not the owner). */
export async function listUserIds(kv: KVNamespace): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: USER_PREFIX, cursor });
    for (const k of page.keys) {
      const id = k.name.slice(USER_PREFIX.length);
      if (USER_ID_RE.test(id) && id !== OWNER) ids.push(id);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return ids;
}

/** Everyone the crons run for: the owner first, then each tester that isn't disabled. */
export async function allUsers(kv: KVNamespace): Promise<string[]> {
  const out = [OWNER];
  for (const id of await listUserIds(kv)) {
    const u = await getUser(kv, id);
    if (u && !u.disabled) out.push(id);
  }
  return out;
}

export function kvPrefix(uid: string): string {
  if (uid === OWNER) return '';
  if (!USER_ID_RE.test(uid)) throw new HttpError(500, 'bad_user', 'Bad user id');
  return `u:${uid}:`;
}

/** A KV view where every key is put under the user's prefix. list() strips the prefix back off. */
export function scopedKv(kv: KVNamespace, prefix: string): KVNamespace {
  if (!prefix) return kv;
  const p = (k: string) => prefix + k;
  const view = {
    get: (k: string, o?: unknown) => (kv.get as (k: string, o?: unknown) => Promise<unknown>)(p(k), o),
    getWithMetadata: (k: string, o?: unknown) => (kv.getWithMetadata as (k: string, o?: unknown) => Promise<unknown>)(p(k), o),
    put: (k: string, v: string | ArrayBuffer | ArrayBufferView | ReadableStream, o?: KVNamespacePutOptions) => kv.put(p(k), v, o),
    delete: (k: string) => kv.delete(p(k)),
    list: async (o: KVNamespaceListOptions = {}) => {
      const r = await kv.list({ ...o, prefix: p(o.prefix ?? '') });
      return { ...r, keys: r.keys.map((k) => ({ ...k, name: k.name.slice(prefix.length) })) };
    },
  };
  return view as unknown as KVNamespace;
}

/** The env one user's requests and crons run with: KV scoped to them, plus their id and time zone. */
export function scopeEnv(env: Env, uid: string, tz?: string): Env {
  const raw = env.RAW_KV ?? env.PLATES_KV;
  return { ...env, RAW_KV: raw, PLATES_KV: scopedKv(raw, kvPrefix(uid)), UID: uid, TZ: tz ?? DEFAULT_TZ };
}

/** Env for a user id, loading the tester's time zone. Throws 401 when the tester is gone or disabled. */
export async function envFor(env: Env, uid: string): Promise<Env> {
  if (uid === OWNER) return scopeEnv(env, OWNER, env.OWNER_TZ || DEFAULT_TZ);
  const u = await getUser(env.RAW_KV ?? env.PLATES_KV, uid);
  if (!u || u.disabled) throw new HttpError(401, 'unauthorized', 'Please log in again');
  return scopeEnv(env, uid, u.tz);
}

export const uidOf = (env: Env) => env.UID ?? OWNER;
export const tzOf = (env: Env) => env.TZ ?? DEFAULT_TZ;
export const rawKv = (env: Env) => env.RAW_KV ?? env.PLATES_KV;
