import { useState } from 'preact/hooks';
import { api, ApiError, errorMessage, setToken } from '../api';
import { rememberUser, type UserInfo } from '../userInfo';

export function Login({ onSuccess }: { onSuccess: () => void }) {
  const [passcode, setPasscode] = useState('');
  // Invited testers sign in with their name; the owner leaves it empty. Remembered on this device.
  const [name, setName] = useState(() => localStorage.getItem('plates.loginName') ?? new URLSearchParams(location.search).get('user') ?? '');
  const [showName, setShowName] = useState(() => !!name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: Event) {
    e.preventDefault();
    if (!passcode || busy) return;
    setBusy(true);
    setError('');
    try {
      const n = showName ? name.trim() : '';
      const res = await api<{ token: string; user?: UserInfo }>('POST', '/auth/login', n ? { passcode, name: n } : { passcode });
      if (n) localStorage.setItem('plates.loginName', n); else localStorage.removeItem('plates.loginName');
      const switched = localStorage.getItem('plates.uid') !== null && localStorage.getItem('plates.uid') !== (res.user?.id ?? 'owner');
      rememberUser(res.user);
      setToken(res.token);
      if (switched) { location.reload(); return; } // start clean as the new user
      setPasscode('');
      onSuccess();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'wrong_passcode' ? (showName && name.trim() ? 'Wrong name or passcode.' : 'Wrong passcode.') : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main class="login">
      <img class="logo" src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" width="96" height="96" />
      <h1>Plates</h1>
      <form onSubmit={submit} class="card">
        {showName && (
          <>
            <label for="name">Name</label>
            <input id="name" type="text" autocomplete="username" autocapitalize="none" spellcheck={false}
              value={name} onInput={(e) => setName(e.currentTarget.value)} />
          </>
        )}
        <label for="passcode">Passcode</label>
        <input
          id="passcode"
          type="password"
          autocomplete="current-password"
          value={passcode}
          onInput={(e) => setPasscode(e.currentTarget.value)}
          autofocus={!showName || !!name}
        />
        {error && <p class="error" role="alert">{error}</p>}
        <button class="btn primary" type="submit" disabled={busy || !passcode}>
          {busy ? 'Checking…' : 'Unlock'}
        </button>
        <button type="button" class="btn link" onClick={() => setShowName(!showName)}>
          {showName ? 'Sign in as the owner' : 'Signing in with a name?'}
        </button>
      </form>
    </main>
  );
}
