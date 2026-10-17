import { photosConsentUrl } from '../api/client';
import { useGPhotos } from '../store/gphotos';
import { Button, Modal, Spinner } from './ui';

/** Progress for a Google Photos Picker import. */
export function ImportDialog() {
  const s = useGPhotos();
  const done = s.counts.imported + s.counts.failed + s.counts.skipped;
  const pct = s.counts.total ? Math.round((done / s.counts.total) * 100) : 0;
  return (
    <Modal open={s.open} onClose={s.close} title="Import from Google Photos">
      {s.phase === 'starting' && (
        <p className="flex items-center gap-2 text-sm text-ink-300">
          <Spinner /> Opening Google Photos…
        </p>
      )}
      {s.phase === 'picking' && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="flex items-center gap-2 text-ink-300">
            <Spinner /> Choose photos in the Google Photos window, then tap <b>Done</b>. This dialog updates automatically.
          </p>
          {s.pickerUri && (
            <a href={s.pickerUri} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center justify-center rounded-lg bg-coral-500 px-4 font-medium text-white">
              {s.popupBlocked ? 'Open Google Photos' : 'Re-open Google Photos'}
            </a>
          )}
          <Button variant="ghost" onClick={s.cancel}>
            Cancel import
          </Button>
        </div>
      )}
      {(s.phase === 'importing' || s.phase === 'done') && (
        <div className="flex flex-col gap-3 text-sm">
          <div className="h-2 overflow-hidden rounded-full bg-ink-700">
            <div className="h-full bg-coral-500 transition-all" style={{ width: `${s.phase === 'done' ? 100 : pct}%` }} />
          </div>
          <p className="text-ink-300">
            {s.phase === 'done' ? 'Finished: ' : 'Importing: '}
            {s.counts.imported} imported
            {s.counts.total ? ` of ${s.counts.total}` : ''}
            {s.counts.failed ? ` · ${s.counts.failed} failed` : ''}
            {s.counts.skipped ? ` · ${s.counts.skipped} skipped` : ''}
          </p>
          {s.failures.length > 0 && (
            <details open className="rounded-lg bg-red-950/40 p-3">
              <summary className="cursor-pointer text-red-300">Failed items</summary>
              <ul className="mt-2 space-y-1 text-xs text-red-200">
                {s.failures.map((f, i) => (
                  <li key={i}>
                    <b>{f.filename}</b>: {f.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {s.skipped.length > 0 && (
            <details className="rounded-lg bg-ink-800 p-3">
              <summary className="cursor-pointer text-ink-300">Skipped items ({s.skipped.length})</summary>
              <ul className="mt-2 space-y-1 text-xs text-ink-300">
                {s.skipped.map((f, i) => (
                  <li key={i}>
                    <b>{f.filename}</b>: {f.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {s.phase === 'done' ? (
            <Button variant="primary" onClick={s.close}>
              Done
            </Button>
          ) : (
            <Button variant="ghost" onClick={s.cancel}>
              Cancel
            </Button>
          )}
        </div>
      )}
      {s.phase === 'reconnect' && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-amber-300">{s.error ?? 'Google Photos access has expired.'}</p>
          <p className="text-ink-300">Google revokes access after a while (after 7 days while the app is in Testing mode). Reconnect to continue.</p>
          <a href={photosConsentUrl(location.pathname + '?gphotos=resume')} className="inline-flex h-10 items-center justify-center rounded-lg bg-coral-500 px-4 font-medium text-white">
            Reconnect Google Photos
          </a>
        </div>
      )}
      {s.phase === 'error' && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-red-300">{s.error}</p>
          <Button onClick={s.close}>Close</Button>
        </div>
      )}
    </Modal>
  );
}
