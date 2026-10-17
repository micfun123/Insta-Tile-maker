import { useEffect, useState } from 'react';
import { api, ApiError, loginUrl } from '../api/client';
import { TemplateThumb } from '../components/TemplateThumb';
import { Button, Logo, Spinner } from '../components/ui';
import { linkProps, navigate } from '../lib/router';
import { migrateDoc } from '../model/migrate';
import type { ProjectDoc } from '../model/types';
import { useSession } from '../store/session';
import { toast } from '../store/toast';

/** Public, read-only preview of a shared template. */
export function SharePage({ shareId }: { shareId: string }) {
  const status = useSession((s) => s.status);
  const [data, setData] = useState<{ name: string; doc: ProjectDoc; hasThumb: boolean } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.shared(shareId).then(
      (d) => setData({ ...d, doc: migrateDoc(d.doc) }),
      (e) => setError(e instanceof ApiError && e.status === 404 ? 'This share link is invalid or has been revoked.' : (e as Error).message),
    );
  }, [shareId]);

  const importIt = async () => {
    setBusy(true);
    try {
      await api.importShared(shareId);
      toast.success('Added to your templates');
      navigate('/templates');
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col items-center gap-6 p-6">
      <a {...linkProps('/')} className="flex items-center gap-2 font-semibold">
        <Logo /> Carousel Studio
      </a>
      {error && <p className="text-ink-300">{error}</p>}
      {!data && !error && <Spinner className="h-8 w-8" />}
      {data && (
        <div className="flex w-full max-w-3xl flex-col items-center gap-5 rounded-2xl bg-ink-850 p-6">
          <h1 className="text-xl font-semibold">{data.name}</h1>
          <p className="text-sm text-ink-300">
            Shared carousel template · {data.doc.slideCount} slide{data.doc.slideCount > 1 ? 's' : ''} · {data.doc.ratio}
          </p>
          <div className="flex w-full items-center justify-center rounded-xl bg-ink-800 p-4">
            <TemplateThumb doc={data.doc} src={data.hasThumb ? `/api/shared/${shareId}/thumb` : null} className="max-h-60" />
          </div>
          {status === 'signedIn' ? (
            <Button variant="primary" disabled={busy} onClick={importIt}>
              {busy && <Spinner className="h-4 w-4" />} Import to my templates
            </Button>
          ) : (
            <a href={loginUrl(`/t/${shareId}`)} className="inline-flex h-11 items-center rounded-full bg-coral-500 px-6 font-medium text-white">
              Sign in to import this template
            </a>
          )}
        </div>
      )}
    </div>
  );
}
