// Weigh-in reminder: a cron runs every 15 minutes. Starting at your chosen time (Central) it sends "Time to weigh in",
// then repeats every `gap` minutes, up to `count` times a day, stopping as soon as today's weigh-in is logged.
import { chicagoDate } from '../../shared/schema';
import type { Env } from './env';
import { HttpError } from './http';
import { sendToAll } from './push';
import { tzOf } from './users';

const KEY = 'remind:weigh';
const SENT_KEY = 'remind:weigh:sent'; // "YYYY-MM-DD:n" = reminders already sent today

export interface WeighReminder { on: boolean; time: string; count: number; gap: number } // time "HH:MM" 24 h, Central
export const DEFAULT_REMINDER: WeighReminder = { on: false, time: '08:45', count: 3, gap: 45 };
const COUNTS = [1, 2, 3, 4];
const GAPS = [30, 45, 60, 90];

export async function getWeighReminder(env: Env): Promise<WeighReminder> {
  try { return { ...DEFAULT_REMINDER, ...(JSON.parse((await env.PLATES_KV.get(KEY)) ?? '{}') as Partial<WeighReminder>) }; } catch { return DEFAULT_REMINDER; }
}

export async function setWeighReminder(env: Env, body: unknown): Promise<WeighReminder> {
  const b = (body ?? {}) as Record<string, unknown>;
  const time = String(b.time ?? '');
  if (!/^([01]\d|2[0-3]):(00|15|30|45)$/.test(time)) throw new HttpError(400, 'bad_time', 'time must be HH:MM on a quarter hour');
  const count = b.count == null ? DEFAULT_REMINDER.count : Number(b.count);
  const gap = b.gap == null ? DEFAULT_REMINDER.gap : Number(b.gap);
  if (!COUNTS.includes(count)) throw new HttpError(400, 'bad_count', 'count must be 1–4');
  if (!GAPS.includes(gap)) throw new HttpError(400, 'bad_gap', 'gap must be 30, 45, 60 or 90 minutes');
  const r: WeighReminder = { on: b.on === true, time, count, gap };
  await env.PLATES_KV.put(KEY, JSON.stringify(r));
  return r;
}

/** Minutes after midnight in Central time, rounded down to the quarter hour. */
export function chicagoMinutes(at: Date, tz = 'America/Chicago'): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Math.floor(Number(p.minute) / 15) * 15;
}
export const chicagoSlot = (at: Date) => {
  const m = chicagoMinutes(at);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** Which reminder (0-based) is due at this quarter hour, or null. 45-min gaps land on quarter hours too. */
export function dueIndex(r: WeighReminder, minutes: number): number | null {
  const [h, m] = r.time.split(':').map(Number);
  const diff = minutes - (h! * 60 + m!);
  if (diff < 0 || diff % r.gap !== 0) return null;
  const k = diff / r.gap;
  return k < r.count ? k : null;
}

/** Called by the 15-minute cron. `weighedToday` is injected so tests don't need the Sheet. */
export async function runWeighReminder(env: Env, at: Date, weighedToday: (date: string) => Promise<boolean>): Promise<'off' | 'not_time' | 'already_sent' | 'weighed' | 'sent'> {
  const r = await getWeighReminder(env);
  if (!r.on) return 'off';
  const tz = tzOf(env);
  const k = dueIndex(r, chicagoMinutes(at, tz));
  if (k == null) return 'not_time';
  const today = chicagoDate(at, tz);
  const [day, n] = ((await env.PLATES_KV.get(SENT_KEY)) ?? '').split(':');
  const sentToday = day === today ? Number(n) || 0 : 0;
  if (sentToday > k) return 'already_sent';
  await env.PLATES_KV.put(SENT_KEY, `${today}:${k + 1}`);
  if (await weighedToday(today)) return 'weighed';
  await sendToAll(env, 'weigh');
  return 'sent';
}

// ---------- Meal reminders ----------
// One "log your lunch" push per meal at a chosen time, skipped when that meal already has something logged today.

export const REMIND_MEALS = ['breakfast', 'lunch', 'dinner'] as const;
export type RemindMeal = (typeof REMIND_MEALS)[number];
export interface MealReminder { on: boolean; time: string }
export type MealReminders = Record<RemindMeal, MealReminder>;
export const DEFAULT_MEALS: MealReminders = {
  breakfast: { on: false, time: '10:00' }, lunch: { on: false, time: '13:00' }, dinner: { on: false, time: '19:00' },
};
const MEALS_KEY = 'remind:meals';
const MEALS_SENT_KEY = 'remind:meals:sent'; // "YYYY-MM-DD:breakfast,lunch" = handled today

export async function getMealReminders(env: Env): Promise<MealReminders> {
  try { return { ...DEFAULT_MEALS, ...(JSON.parse((await env.PLATES_KV.get(MEALS_KEY)) ?? '{}') as Partial<MealReminders>) }; } catch { return DEFAULT_MEALS; }
}

export async function setMealReminders(env: Env, body: unknown): Promise<MealReminders> {
  const b = (body ?? {}) as Record<string, { on?: unknown; time?: unknown } | undefined>;
  const next = {} as MealReminders;
  for (const m of REMIND_MEALS) {
    const time = String(b[m]?.time ?? '');
    if (!/^([01]\d|2[0-3]):(00|15|30|45)$/.test(time)) throw new HttpError(400, 'bad_time', `${m} time must be HH:MM on a quarter hour`);
    next[m] = { on: b[m]?.on === true, time };
  }
  await env.PLATES_KV.put(MEALS_KEY, JSON.stringify(next));
  return next;
}

/**
 * Called by the 15-minute cron. A meal stays due for one extra tick, so it can wait when the weigh-in reminder just went
 * out (pushes carry no data: two at once would show the same text). Returns the meal sent, if any.
 */
export async function runMealReminders(env: Env, at: Date, loggedMeals: (date: string) => Promise<Set<string>>): Promise<RemindMeal | null> {
  const r = await getMealReminders(env);
  const tz = tzOf(env);
  const now = chicagoMinutes(at, tz);
  const due = REMIND_MEALS.filter((m) => {
    const [h, min] = r[m].time.split(':').map(Number);
    const late = now - (h! * 60 + min!);
    return r[m].on && (late === 0 || late === 15);
  });
  if (!due.length) return null;
  const today = chicagoDate(at, tz);
  const [day, list] = ((await env.PLATES_KV.get(MEALS_SENT_KEY)) ?? '').split(':');
  const handled = day === today && list ? list.split(',') : [];
  const open = due.filter((m) => !handled.includes(m));
  if (!open.length) return null;
  const logged = await loggedMeals(today);
  const send = open.find((m) => !logged.has(m)) ?? null; // one per tick
  const done = open.filter((m) => logged.has(m) || m === send);
  await env.PLATES_KV.put(MEALS_SENT_KEY, `${today}:${[...handled, ...done].join(',')}`);
  if (send) await sendToAll(env, send);
  return send;
}
