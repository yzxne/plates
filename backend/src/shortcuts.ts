// iPhone Shortcuts integration: a separate revocable key (never the passcode) and three small endpoints.
// Setup guide: docs/shortcuts.md.
import { nameScore } from '../../shared/ai';
import { targetsFor, type StoredCheckIn } from '../../shared/coaching';
import { entryToRow, foodToRow, makeEntry, rowToEntry, rowToFood, totals, type Food, type LogEntry } from '../../shared/nutrition';
import { chicagoDate, DEFAULT_TIMEZONE, mealForMinutes, type Row } from '../../shared/schema';
import { cleanContext, estimate } from './ai';
import { b64urlEncode, randomBytes, timingSafeEqual } from './crypto';
import type { Env } from './env';
import { searchUsda } from './food';
import { searchFatSecret } from './fatsecret';
import { HttpError } from './http';
import { applyFilters, type Sheets } from './sheets';
import { kvPrefix, OWNER, rawKv, uidOf } from './users';

const KEY_HASH = 'shortcut:key_hash';
const KEY_CREATED = 'shortcut:key_created';
const PREFIX = 'plk_';

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

// Testers' keys are found through a global map "skey:<hash>" → user id. The owner's key also lives at the
// original unprefixed KEY_HASH (keys made before multi-user have no map entry).
const mapKey = (hash: string) => `skey:${hash}`;

/** Makes a new key (shown once). Only its hash is stored, so a KV leak can't be replayed. Replaces any old key. */
export async function createShortcutKey(env: Env, nowMs = Date.now()): Promise<{ key: string; created_at: string }> {
  await revokeShortcutKey(env);
  const key = PREFIX + b64urlEncode(randomBytes(32));
  const created_at = new Date(nowMs).toISOString();
  const hash = b64urlEncode(await sha256(key));
  await env.PLATES_KV.put(KEY_HASH, hash);
  await env.PLATES_KV.put(KEY_CREATED, created_at);
  await rawKv(env).put(mapKey(hash), uidOf(env));
  return { key, created_at };
}

export async function revokeShortcutKey(env: Env): Promise<void> {
  const old = await env.PLATES_KV.get(KEY_HASH);
  if (old) await rawKv(env).delete(mapKey(old));
  await env.PLATES_KV.delete(KEY_HASH);
  await env.PLATES_KV.delete(KEY_CREATED);
}

export async function shortcutKeyStatus(env: Env): Promise<{ exists: boolean; created_at: string | null }> {
  const [h, c] = await Promise.all([env.PLATES_KV.get(KEY_HASH), env.PLATES_KV.get(KEY_CREATED)]);
  return { exists: !!h, created_at: h ? c : null };
}

/** Checks the Shortcuts key and returns whose it is. `kv` is the raw (unscoped) namespace. */
export async function requireShortcutKey(request: Request, kv: KVNamespace): Promise<string> {
  const bad = () => new HttpError(401, 'bad_shortcut_key', 'Shortcuts key missing or revoked. Make a new one in Plates → Settings → Shortcuts.');
  const m = /^Bearer\s+(plk_[A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('Authorization') ?? '');
  if (!m) throw bad();
  const actual = b64urlEncode(await sha256(m[1]!));
  const mapped = await kv.get(mapKey(actual));
  // The map entry is only trusted if that user's stored hash still matches (it is removed on revoke, but be strict).
  const uid = mapped ?? OWNER;
  const stored = await kv.get(kvPrefix(uid) + KEY_HASH);
  if (!stored || !timingSafeEqual(new TextEncoder().encode(actual), new TextEncoder().encode(stored))) throw bad();
  return uid;
}

// tz = the key owner's time zone (users.ts); index.ts passes it in.
const chicagoTime = (at: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
const live = (rows: Row[]) => applyFilters(rows, undefined, false);

// ---------- Weight (Apple Health → Plates) ----------

export async function shortcutWeight(sheets: Sheets, body: { weight?: unknown; unit?: unknown; date?: unknown; force?: unknown }, now = new Date(), tz = DEFAULT_TIMEZONE) {
  // No weigh-in found in Health today → the shortcut sends nothing. That's normal, not an error.
  if (body.weight == null || (typeof body.weight === 'string' && body.weight.trim() === '')) {
    return { ok: true, added: false, message: 'No weight from Health today — nothing logged.' };
  }
  let w = typeof body.weight === 'string' ? parseFloat(body.weight) : Number(body.weight);
  const unit = String(body.unit ?? 'lb').toLowerCase();
  if (unit.startsWith('kg')) w *= 2.2046226218;
  if (!(w > 50 && w < 800)) throw new HttpError(400, 'bad_weight', 'Send a weight between 50 and 800 lb (or the same in kg with "unit": "kg").');
  const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : chicagoDate(now, tz);
  const weight_lb = Math.round(w * 10) / 10;
  const all = live((await sheets.readTabs(['Weights'])).Weights!.rows.map((r) => r.data));
  const today = all.filter((r) => String(r.date) === date);
  // Guard against wrong units / wrong Health field: refuse readings far from your recent weight (send "force": true to override).
  const recent = all.filter((r) => String(r.date) <= date).sort((a, b) => `${b.date}${b.time}`.localeCompare(`${a.date}${a.time}`))[0];
  const last = recent ? Number(recent.weight_lb) : 0;
  if (last > 0 && Math.abs(weight_lb - last) / last > 0.1 && body.force !== true) {
    throw new HttpError(422, 'weight_unusual', `${weight_lb} lb is far from your last weigh-in (${last} lb). Check the shortcut sends Health's Weight value and the right unit ("lb" or "kg").`);
  }
  // Health often re-sends the same reading; don't log it twice.
  if (today.some((r) => Math.abs(Number(r.weight_lb) - weight_lb) < 0.05)) {
    return { ok: true, added: false, message: `Already logged ${weight_lb} lb for ${date}.` };
  }
  await sheets.append('Weights', [{ id: crypto.randomUUID(), date, time: chicagoTime(now, tz), weight_lb, notes: 'Apple Health (Shortcut)' }]);
  return { ok: true, added: true, message: `Logged ${weight_lb} lb.` };
}

// ---------- Sleep (Apple Health → Plates) ----------

/**
 * "23:40", "11:40 PM", "Nov 16, 2026 at 11:40 PM" (iOS uses a narrow no-break space before PM),
 * or an ISO date-time → "HH:MM". ISO with a zone is converted to Central; text times are taken as written.
 */
export function toClock(v: unknown, pick: 'first' | 'last' = 'first', tz = DEFAULT_TIMEZONE): string {
  // A list (Shortcuts sends every sample's Start/End Date when you pick that property on [Health Samples]):
  // samples are sorted oldest first, so bedtime = first, wake = last.
  if (Array.isArray(v)) return toClock(pick === 'first' ? v[0] : v.at(-1), 'first', tz);
  const s = String(v ?? '').replace(/[  ]/g, ' ').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? '' : chicagoTime(d, tz);
  }
  const all = [...s.matchAll(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp]\.?[Mm]\.?)?/g)];
  const m = pick === 'first' ? all[0] : all.at(-1);
  if (m) {
    let h = Number(m[1]);
    const ap = m[3]?.replace(/\./g, '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    return h < 24 && Number(m[2]) < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : '';
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) || !/\d{4}/.test(s) ? '' : chicagoTime(d, tz);
}

/** Minutes asleep from what the Shortcut sends. Health durations come as seconds; people type hours. */
export function sleepMinutes(body: { hours?: unknown; minutes?: unknown; seconds?: unknown; asleep?: unknown }): number | null {
  const num = (v: unknown) => (v == null || v === '' ? NaN : typeof v === 'string' ? parseFloat(v.replace(',', '.')) : Number(v));
  // Text like "7 hr 12 min" or "7h 12m" (how Shortcuts may print a duration).
  const text = typeof body.asleep === 'string' ? /^\s*(?:(\d+(?:[.,]\d+)?)\s*h[a-z]*)?\s*(?:(\d+)\s*m[a-z]*)?\s*$/i.exec(body.asleep) : null;
  if (text && (text[1] || text[2])) return (text[1] ? parseFloat(text[1].replace(',', '.')) * 60 : 0) + (text[2] ? Number(text[2]) : 0);
  const sec = num(body.seconds), min = num(body.minutes), hr = num(body.hours), any = num(body.asleep);
  if (sec > 0) return sec / 60;
  if (min > 0) return min;
  if (hr > 0) return hr * 60;
  if (any > 0) return any > 1440 ? any / 60 : any > 24 ? any : any * 60; // seconds / minutes / hours
  return null;
}

export async function shortcutSleep(sheets: Sheets, body: Record<string, unknown>, now = new Date(), tz = DEFAULT_TIMEZONE) {
  const raw = sleepMinutes(body);
  if (raw == null) {
    // Nothing at all: Find Health Samples matched no sleep. Usually the Watch hasn't synced last night yet.
    const empty = ['asleep', 'bed', 'wake', 'hours', 'minutes', 'seconds'].every((k) => {
      const v = body[k];
      return v == null || (Array.isArray(v) ? v.every((x) => String(x ?? '').trim() === '') : String(v).trim() === '');
    });
    if (empty) {
      return { ok: true, added: false, message: 'No sleep in Apple Health yet — nothing logged. The Watch can take 10–30 minutes after you wake to sync it; run the Shortcut again later.' };
    }
    // Echo what arrived so a broken Shortcut variable is easy to spot.
    const got = Object.entries(body).filter(([k]) => k !== 'date').map(([k, v]) => `${k}=${JSON.stringify(v).slice(0, 40)}`).join(', ') || 'nothing';
    return { ok: true, added: false, message: `No sleep from Health last night — nothing logged. Plates received: ${got}.` };
  }
  const asleep_min = Math.round(raw);
  if (asleep_min < 30 || asleep_min > 16 * 60) {
    throw new HttpError(400, 'bad_sleep', `${asleep_min} minutes doesn't look like a night's sleep. Send "seconds", "minutes" or "hours" asleep.`);
  }
  const date = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date) ? body.date : chicagoDate(now, tz);
  // Afternoon re-runs look back too few hours to see the whole night: keep the longer one already saved.
  if (body.date === undefined && Number(chicagoTime(now, tz).slice(0, 2)) >= 12) {
    const saved = live((await sheets.readTabs(['Sleep'])).Sleep!.rows.map((r) => r.data)).find((r) => String(r.date) === date);
    if (saved && Number(saved.asleep_min) > asleep_min) return { ok: true, added: false, message: "Last night's sleep is already logged." };
  }
  const bed_time = toClock(body.bed, 'first', tz), wake_time = toClock(body.wake, 'last', tz);
  const row = { date, asleep_min, ...(bed_time && { bed_time }), ...(wake_time && { wake_time }), notes: 'Apple Health (Shortcut)' };
  // One night per morning: running it again replaces that morning's numbers.
  await sheets.upsertBy('Sleep', 'date', [row]);
  // Say when bed/wake were sent but unreadable, so a wrong Shortcut variable is easy to spot.
  const odd = [['bed', body.bed, bed_time], ['wake', body.wake, wake_time]].filter(([, raw, t]) => String(raw ?? '').trim() && !t)
    .map(([k, raw]) => `${k}=${JSON.stringify(raw).slice(0, 40)}`);
  const times = bed_time && wake_time ? ` (${bed_time}–${wake_time})` : !body.bed && !body.wake ? ' (no bed/wake times were sent)' : '';
  return { ok: true, added: true, message: `Logged ${Math.floor(asleep_min / 60)} h ${asleep_min % 60} m of sleep${times}.${odd.length ? ` Couldn't read: ${odd.join(', ')}.` : ''}` };
}

// ---------- Today's totals (for the evening nudge) ----------

function rowToCheckIn(r: Row): StoredCheckIn {
  let plan = {};
  try { plan = JSON.parse(String(r.day_targets_json || '{}')); } catch { plan = {}; }
  return { date: String(r.date), plan, avg: 0, expenditure: Number(r.expenditure_kcal), confidence: String(r.confidence ?? ''), reason: '', trend: Number(r.trend_weight_lb) };
}

async function dayTotals(sheets: Sheets, date: string) {
  const d = await sheets.readTabs(['FoodLog', 'Days', 'CheckIns']);
  const entries = live(d.FoodLog!.rows.map((r) => r.data)).filter((r) => String(r.date) === date).map(rowToEntry);
  const day = live(d.Days!.rows.map((r) => r.data)).find((r) => String(r.date) === date);
  const target = targetsFor(date, d.CheckIns!.rows.map((r) => rowToCheckIn(r.data)));
  return { entries, t: totals(entries), target, complete: day?.day_complete === true || day?.day_complete === 'TRUE' };
}

/** `day`: "today" (default), "yesterday", or YYYY-MM-DD — e.g. a morning Shortcut sends yesterday's totals to Apple Health. */
export async function shortcutSummary(sheets: Sheets, now = new Date(), day = 'today', tz = DEFAULT_TIMEZONE) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? day
    : day === 'yesterday' ? chicagoDate(new Date(now.getTime() - 86400000), tz) : chicagoDate(now, tz);
  const { entries, t, target, complete } = await dayTotals(sheets, date);
  const left = target ? target.kcal - t.kcal : null;
  const k = (n: number) => Math.round(n).toLocaleString('en-US');
  const text = !entries.length
    ? 'Nothing logged today yet.'
    : `${k(t.kcal)}${target ? ` of ${k(target.kcal)}` : ''} kcal${left != null ? ` · ${left >= 0 ? `${k(left)} left` : `${k(-left)} over`}` : ''} · protein ${k(t.protein_g)}${target ? `/${k(target.protein_g)}` : ''} g.${complete ? '' : ' Day not marked complete.'}`;
  return {
    date, kcal: t.kcal, protein_g: t.protein_g, carbs_g: t.carbs_g, fat_g: t.fat_g,
    fiber_g: t.fiber_g ?? 0, sugar_g: t.sugar_g ?? 0, sodium_mg: t.sodium_mg ?? 0,
    kcal_target: target?.kcal ?? null, kcal_left: left, items: entries.length, day_complete: complete, text,
  };
}

// ---------- Quick log ("2 eggs and toast") ----------

const norm = (s: string) => s.trim().toLowerCase();

function matchSaved(name: string, foods: Food[]): Food | undefined {
  return foods.find((f) => norm(f.name) === norm(name))
    ?? foods.find((f) => f.source !== 'quick' && nameScore(f.name, name) === 1 && nameScore(name, f.name) === 1);
}

export async function shortcutLog(env: Env, sheets: Sheets, body: { text?: unknown; meal?: unknown }, now = new Date()) {
  const tz = env.TZ ?? DEFAULT_TIMEZONE;
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 2 || text.length > 300) throw new HttpError(400, 'bad_text', 'Say what you ate, e.g. "2 eggs and a slice of toast".');
  const date = chicagoDate(now, tz);
  const settings = await sheets.readSettings();
  const [h, m] = chicagoTime(now, tz).split(':').map(Number) as [number, number];
  const meal = (['breakfast', 'lunch', 'dinner', 'snack'] as const).find((x) => x === body.meal) ?? mealForMinutes(h * 60 + m, settings);

  const est = await estimate(env, sheets, { description: text, images: [], context: { ...cleanContext({}), hasSide: false } }, now.getTime());
  const foods = live((await sheets.readTabs(['Foods'])).Foods!.rows.map((r) => r.data)).map(rowToFood);
  const logged: LogEntry[] = [];
  const missed: string[] = [...est.skipped];
  const newFoods: Food[] = [];
  for (const item of est.items) {
    let food = matchSaved(item.name, foods);
    if (!food) {
      // USDA first; FatSecret when USDA has nothing or is down (its search returned 400s on 2026-12-20).
      let found = await searchUsda(item.name, env.USDA_API_KEY).catch(() => [] as Food[]);
      if (!found.length) found = await searchFatSecret(env, item.name).catch(() => [] as Food[]);
      const hit = found.find((f) => !f.brand) ?? found[0];
      if (hit) {
        food = foods.find((f) => f.source === hit.source && f.source_id === hit.source_id) ?? { ...hit, id: crypto.randomUUID() };
        if (!foods.includes(food)) { foods.push(food); newFoods.push(food); }
      }
    }
    if (!food) { missed.push(item.name); continue; }
    logged.push(makeEntry({ id: crypto.randomUUID(), date, meal, food, grams: item.grams, method: 'shortcut', notes: `"${text}"`, is_estimate: true }));
  }
  if (newFoods.length) await sheets.append('Foods', newFoods.map(foodToRow).map((r, i) => ({ ...r, id: newFoods[i]!.id! })));
  if (logged.length) await sheets.append('FoodLog', logged.map(entryToRow));

  // Keep the day's totals current so coaching sees them even if the app isn't opened today.
  const day = await dayTotals(sheets, date);
  await sheets.upsertBy('Days', 'date', [{
    date, total_kcal: day.t.kcal, total_protein_g: day.t.protein_g, total_carbs_g: day.t.carbs_g, total_fat_g: day.t.fat_g,
  }]);

  const kcal = Math.round(logged.reduce((s, e) => s + e.n.kcal, 0));
  const label = meal.charAt(0).toUpperCase() + meal.slice(1);
  const message = logged.length
    ? `Logged ${logged.map((e) => e.food_name.split(',')[0]!.toLowerCase()).join(', ')} to ${label}, about ${kcal.toLocaleString('en-US')} kcal.${missed.length ? ` Couldn't find: ${missed.join(', ')}.` : ''}`
    : `Couldn't match any food in "${text}". Try different words or log it in the app.`;
  return { ok: logged.length > 0, message, meal, kcal, items: logged.map((e) => ({ name: e.food_name, grams: e.grams, kcal: e.n.kcal })), missed };
}
