import { useEffect } from 'react';
import { Toasts } from './components/Toasts';
import { Spinner } from './components/ui';
import { usePath } from './lib/router';
import { EditorPage } from './pages/Editor';
import { Home } from './pages/Home';
import { SettingsPage } from './pages/Settings';
import { SharePage } from './pages/SharePage';
import { SignIn } from './pages/SignIn';
import { TemplatesPage } from './pages/Templates';
import { useSession } from './store/session';

export function App() {
  const path = usePath();
  const status = useSession((s) => s.status);
  const refresh = useSession((s) => s.refresh);

  useEffect(() => {
    refresh();
    const on = () => useSession.setState({ status: 'signedOut', me: null });
    window.addEventListener('cs:unauthenticated', on);
    return () => window.removeEventListener('cs:unauthenticated', on);
  }, [refresh]);

  const share = path.match(/^\/t\/([A-Za-z0-9]+)$/);
  let page: React.ReactNode;
  if (share) page = <SharePage shareId={share[1]} />;
  else if (status === 'loading')
    page = (
      <div className="flex h-full items-center justify-center">
        <Spinner className="h-8 w-8" />
      </div>
    );
  else if (status === 'error')
    page = (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-ink-300">
        <p>Can’t reach the server.</p>
        <button className="text-coral-400 underline" onClick={refresh}>
          Retry
        </button>
      </div>
    );
  else if (status === 'signedOut') page = <SignIn />;
  else {
    const proj = path.match(/^\/p\/([a-f0-9]+)$/);
    if (proj) page = <EditorPage key={proj[1]} projectId={proj[1]} />;
    else if (path === '/templates') page = <TemplatesPage />;
    else if (path === '/settings') page = <SettingsPage />;
    else page = <Home />;
  }

  return (
    <>
      {page}
      <Toasts />
    </>
  );
}
