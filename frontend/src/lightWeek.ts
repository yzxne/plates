// Light week: workouts started while it's on use a % of your normal weights. Kept on this phone; ends by itself.
import { shiftDate, today } from './dates';
import { safeStore } from './storage';

const KEY = 'plates.lightWeek.v1';
export const LIGHT_LEVELS = [60, 70, 80] as const;
export interface LightWeek { pct: number; until: string } // until = last day, YYYY-MM-DD

export function getLightWeek(): LightWeek | null {
  try {
    const v = JSON.parse(safeStore.getItem(KEY) ?? 'null') as LightWeek | null;
    return v && v.pct > 0 && v.pct < 100 && v.until >= today() ? v : null;
  } catch {
    return null;
  }
}

/** Turns it on for 7 days starting today (changing the % keeps the end date), or off with null. */
export function setLightWeek(pct: number | null): LightWeek | null {
  if (pct == null) { safeStore.removeItem(KEY); return null; }
  const v = { pct, until: getLightWeek()?.until ?? shiftDate(today(), 6) };
  safeStore.setItem(KEY, JSON.stringify(v));
  return v;
}
