// Plates service worker — only for notifications (rest timer, weigh-in and meal reminders). No offline caching.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Pushes carry no data. The phone asks the API which notification it was for ("rest", "weigh" or a meal);
// if that fails it falls back to "Rest done". iOS requires a visible notification for each push.
const API = new URL(self.location.href).searchParams.get('api');

const REMINDERS = {
  weigh: ['Time to weigh in', 'Before you eat or drink. Tap to log it.'],
  breakfast: ['Log your breakfast', 'Nothing logged for breakfast yet. Tap to add it.'],
  lunch: ['Log your lunch', 'Nothing logged for lunch yet. Tap to add it.'],
  dinner: ['Log your dinner', 'Nothing logged for dinner yet. Tap to add it.'],
};

async function pushKind() {
  if (!API) return 'rest';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    // Which user's push this was: the API keys "last kind" by a hash of this device's push endpoint.
    let q = '';
    const sub = await self.registration.pushManager.getSubscription();
    if (sub) {
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint)));
      q = '?h=' + btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    const r = await fetch(API + '/push/last' + q, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(t);
    const { kind } = await r.json();
    return kind in REMINDERS ? kind : 'rest';
  } catch {
    return 'rest';
  }
}

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    const kind = await pushKind();
    if (REMINDERS[kind]) {
      const [title, body] = REMINDERS[kind];
      await self.registration.showNotification(title, {
        body,
        tag: `plates-${kind}`,
        icon: 'icons/icon-192.png',
      });
      return;
    }
    // Never silent, even with the app open: the in-app beep is muted by the silent switch and iPhone Safari
    // can't vibrate, so the notification is the only thing that buzzes on a silenced phone.
    await self.registration.showNotification('Rest done', {
      body: 'Time for your next set.',
      tag: 'plates-rest',
      renotify: true,
      silent: false,
      icon: 'icons/icon-192.png',
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows[0]) return windows[0].focus();
    return self.clients.openWindow('./');
  })());
});
