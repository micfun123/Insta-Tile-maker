import { useEffect, useState } from 'react';
import { api, imageUrl, photosConsentUrl } from '../api/client';
import { AppHeader } from '../components/AppHeader';
import { Button, formatBytes, Icon, Spinner } from '../components/ui';
import { useImages, useSession } from '../store/session';
import { toast } from '../store/toast';

export function SettingsPage() {
  const me = useSession((s) => s.me)!;
  const refresh = useSession((s) => s.refresh);
  const images = useImages((s) => s.byHash);
  const loaded = useImages((s) => s.loaded);
  const [showPhotos, setShowPhotos] = useState(false);

  useEffect(() => {
    refresh();
    if (!loaded) useImages.getState().load();
  }, [refresh, loaded]);

  const pct = Math.min(100, (me.storage.used / me.storage.quota) * 100);
  const status = me.gphotos;

  const disconnect = async () => {
    await api.gphotosDisconnect();
    refresh();
  };
  const signOut = async () => {
    await api.logout().catch(() => undefined);
    location.href = '/';
  };
  const deleteImage = async (hash: string) => {
    if (!confirm('Delete this photo from your library? Frames using it will show empty.')) return;
    try {
      await api.deleteImage(hash);
      useImages.getState().remove(hash);
      refresh();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="min-h-full">
      <AppHeader active="settings" />
      <main className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
        <section className="rounded-2xl bg-ink-850 p-5">
          <h2 className="mb-3 font-semibold">Account</h2>
          <p className="text-sm">{me.user.name}</p>
          <p className="text-sm text-ink-300">{me.user.email}</p>
          <Button className="mt-4" onClick={signOut}>
            Sign out
          </Button>
        </section>

        <section className="rounded-2xl bg-ink-850 p-5" data-testid="storage">
          <h2 className="mb-3 font-semibold">Storage</h2>
          <div className="h-2.5 overflow-hidden rounded-full bg-ink-700">
            <div className={`h-full ${pct > 90 ? 'bg-red-500' : 'bg-coral-500'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-2 text-sm text-ink-300">
            {formatBytes(me.storage.used)} of {formatBytes(me.storage.quota)} used · {images.size} photos
          </p>
          <Button className="mt-3" onClick={() => setShowPhotos(!showPhotos)}>
            {showPhotos ? 'Hide photo library' : 'Manage photos'}
          </Button>
          {showPhotos && (
            <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-6">
              {!loaded && <Spinner />}
              {[...images.values()].map((i) => (
                <div key={i.hash} className="group relative aspect-square">
                  <img src={imageUrl(i.hash, true)} alt={i.filename ?? ''} className="h-full w-full rounded-lg object-cover" loading="lazy" />
                  <button aria-label="Delete photo" className="absolute right-1 top-1 rounded-full bg-black/70 p-1.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100" onClick={() => deleteImage(i.hash)}>
                    <Icon name="trash" className="h-3.5 w-3.5" />
                  </button>
                  <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[10px]">{formatBytes(i.size)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-2xl bg-ink-850 p-5">
          <h2 className="mb-3 font-semibold">Google Photos</h2>
          {status === 'active' && (
            <>
              <p className="flex items-center gap-2 text-sm text-emerald-300">
                <Icon name="check" className="h-4 w-4" /> Connected
              </p>
              <Button className="mt-3" onClick={disconnect}>
                Disconnect
              </Button>
            </>
          )}
          {status === 'expired' && (
            <>
              <p className="text-sm text-amber-300">Access expired or was revoked.</p>
              <a href={photosConsentUrl('/settings')} className="mt-3 inline-flex h-10 items-center rounded-lg bg-coral-500 px-4 text-sm font-medium text-white">
                Reconnect Google Photos
              </a>
            </>
          )}
          {status === 'none' && (
            <>
              <p className="text-sm text-ink-300">Not connected. You’ll be asked for access the first time you import.</p>
              <a href={photosConsentUrl('/settings')} className="mt-3 inline-flex h-10 items-center rounded-lg bg-ink-700 px-4 text-sm font-medium">
                Connect Google Photos
              </a>
            </>
          )}
          <p className="mt-3 text-xs text-ink-400">Uses the Google Photos Picker: you choose photos in Google’s own window; Carousel Studio only receives the ones you pick.</p>
        </section>
      </main>
    </div>
  );
}
