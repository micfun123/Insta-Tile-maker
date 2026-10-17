import { loginUrl } from '../api/client';
import { Icon, Logo } from '../components/ui';

const errors: Record<string, string> = {
  not_allowed: 'This Google account is not on the allowlist for this Carousel Studio instance.',
  denied: 'Sign-in was cancelled.',
  email_unverified: 'Your Google account email is not verified.',
  state: 'The sign-in link expired. Please try again.',
};

export function SignIn() {
  const err = new URLSearchParams(location.search).get('auth_error');
  return (
    <div className="flex h-full flex-col items-center justify-center gap-8 p-6 text-center">
      <div className="flex flex-col items-center gap-4">
        <Logo className="h-16 w-16" />
        <h1 className="text-3xl font-bold tracking-tight">Carousel Studio</h1>
        <p className="max-w-sm text-ink-300">Compose seamless Instagram carousels: panoramas that flow across slides, layouts, templates and Google Photos import.</p>
      </div>
      {err && <p className="max-w-sm rounded-lg bg-red-900/50 px-4 py-2 text-sm text-red-200">{errors[err] ?? 'Sign-in failed. Please try again.'}</p>}
      <a href={loginUrl(location.pathname === '/' ? '/' : location.pathname)} className="inline-flex h-12 items-center gap-3 rounded-full bg-white px-6 font-medium text-neutral-900 shadow hover:bg-neutral-100">
        <Icon name="google" className="h-5 w-5" /> Sign in with Google
      </a>
    </div>
  );
}
