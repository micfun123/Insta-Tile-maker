import { linkProps } from '../lib/router';
import { useSession } from '../store/session';
import { Logo } from './ui';

export function AppHeader({ active }: { active: 'projects' | 'templates' | 'settings' }) {
  const me = useSession((s) => s.me);
  const tab = (key: typeof active, to: string, label: string) => (
    <a {...linkProps(to)} className={`rounded-lg px-3 py-2 text-sm ${active === key ? 'bg-white/10 text-white' : 'text-ink-300 hover:text-white'}`}>
      {label}
    </a>
  );
  return (
    <header className="pt-safe sticky top-0 z-20 border-b border-white/5 bg-ink-900/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-2">
        <a {...linkProps('/')} className="mr-2 flex items-center gap-2 font-semibold">
          <Logo className="h-7 w-7" /> <span className="hidden sm:inline">Carousel Studio</span>
        </a>
        {tab('projects', '/', 'Projects')}
        {tab('templates', '/templates', 'Templates')}
        <span className="flex-1" />
        <a {...linkProps('/settings')} className={`flex items-center gap-2 rounded-full p-1 ${active === 'settings' ? 'ring-2 ring-coral-500' : ''}`} title="Settings">
          {me?.user.picture ? <img src={me.user.picture} alt="" referrerPolicy="no-referrer" className="h-8 w-8 rounded-full" /> : <span className="flex h-8 w-8 items-center justify-center rounded-full bg-ink-700 text-sm">{(me?.user.email || me?.user.name)?.[0]?.toUpperCase()}</span>}
        </a>
      </div>
    </header>
  );
}
