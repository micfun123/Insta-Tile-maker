import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, authMode, loginUrl, passwordLogin } from '../api/client';
import { Button, Icon, Logo } from '../components/ui';
import { useSession } from '../store/session';

const errors: Record<string, string> = {
  not_allowed: 'This Google account is not on the allowlist for this Carousel Studio instance.',
  denied: 'Sign-in was cancelled.',
  email_unverified: 'Your Google account email is not verified.',
  state: 'The sign-in link expired. Please try again.',
};

export function SignIn() {
  const [mode, setMode] = useState<'loading' | 'google' | 'password'>('loading');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(() => {
    const code = new URLSearchParams(location.search).get('auth_error');
    return code ? (errors[code] ?? 'Sign-in failed. Please try again.') : '';
  });
  const refresh = useSession((s) => s.refresh);

  useEffect(() => {
    authMode().then((m) => setMode(m.password ? 'password' : 'google'), () => setMode('google'));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await passwordLogin(password);
      await refresh();
    } catch (e) {
      setErr(e instanceof ApiError && e.status === 401 ? 'Wrong password.' : e instanceof ApiError && e.status === 429 ? 'Too many attempts. Wait a minute.' : 'Sign-in failed. Please try again.');
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col items-center justify-center gap-8 p-6 text-center">
      <div className="flex flex-col items-center gap-4">
        <Logo className="h-16 w-16" />
        <h1 className="text-3xl font-bold tracking-tight">Carousel Studio</h1>
        <p className="max-w-sm text-ink-300">Compose seamless Instagram carousels: panoramas that flow across slides, layouts, templates and Google Photos import.</p>
      </div>
      {err && <p role="alert" className="max-w-sm rounded-lg bg-red-900/50 px-4 py-2 text-sm text-red-200">{err}</p>}
      {mode === 'google' && (
        <a href={loginUrl(location.pathname === '/' ? '/' : location.pathname)} className="inline-flex h-12 items-center gap-3 rounded-full bg-white px-6 font-medium text-neutral-900 shadow hover:bg-neutral-100">
          <Icon name="google" className="h-5 w-5" /> Sign in with Google
        </a>
      )}
      {mode === 'password' && (
        <form onSubmit={submit} className="flex w-full max-w-xs flex-col gap-3">
          <input
            type="password"
            autoComplete="current-password"
            autoFocus
            required
            aria-label="Password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="h-12 rounded-lg bg-ink-700 px-4 outline-none focus:ring-2 focus:ring-coral-500"
          />
          <Button type="submit" variant="primary" disabled={busy || !password} className="h-12">
            Sign in
          </Button>
        </form>
      )}
    </div>
  );
}
