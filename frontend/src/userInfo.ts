// Who is signed in on this device (owner or an invited tester) and their time zone.
import { setAppTimeZone } from '../../shared/schema';
import { safeStore } from './storage';

export interface UserInfo { id: string; name: string | null; owner?: boolean; tz: string }

const UID_KEY = 'plates.uid';
const TZ_KEY = 'plates.tz';
// Kept when a different user signs in on this device; every other plates.* key holds the previous user's data.
const KEEP = new Set(['plates.session', 'plates.loginName', UID_KEY, TZ_KEY]);

export function loadUserTimeZone(): void {
  setAppTimeZone(safeStore.getItem(TZ_KEY));
}

/** After login: if someone else used Plates on this device, drop their local data (unsent queue, active workout, caches). */
export function rememberUser(u: UserInfo | undefined): void {
  const id = u?.id ?? 'owner';
  const before = safeStore.getItem(UID_KEY);
  if (before !== null && before !== id) {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith('plates.') && !KEEP.has(k)) localStorage.removeItem(k);
    } catch { /* storage blocked */ }
  }
  safeStore.setItem(UID_KEY, id);
  updateTimeZone(u?.tz);
}

/** Saves the user's time zone; true when it changed (the caller may reload so every screen uses it). */
export function updateTimeZone(tz: string | null | undefined): boolean {
  if (!tz || tz === safeStore.getItem(TZ_KEY)) return false;
  safeStore.setItem(TZ_KEY, tz);
  setAppTimeZone(tz);
  return true;
}
