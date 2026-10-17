import { useEffect, useMemo, useState } from 'react';
import { refKey } from '../model/frames';
import { canShareFiles, downloadBlob, exportFiles, renderSlides, upscaleWarnings, zipFiles } from '../lib/export';
import { isTouchDevice } from '../lib/device';
import { useEditor } from '../store/editor';
import { metaMap, useImages } from '../store/session';
import { toast } from '../store/toast';
import { Button, Icon, Modal, Spinner } from './ui';

type Phase = 'check' | 'rendering' | 'ready' | 'error';

export function ExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const doc = useEditor((s) => s.doc);
  const name = useEditor((s) => s.name);
  const byHash = useImages((s) => s.byHash);
  const [phase, setPhase] = useState<Phase>('check');
  const [progress, setProgress] = useState(0);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const warnings = useMemo(() => (doc && open ? upscaleWarnings(doc, metaMap(byHash)) : []), [doc, byHash, open]);
  const urls = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);
  const touch = isTouchDevice();

  const render = async () => {
    if (!doc) return;
    useEditor.getState().setHighlight([]);
    setPhase('rendering');
    setProgress(0);
    try {
      const canvases = await renderSlides(doc, metaMap(byHash), { onProgress: setProgress });
      setFiles(await exportFiles(canvases));
      canvases.forEach((c) => {
        c.width = 0;
        c.height = 0;
      });
      setPhase('ready');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setPhase('error');
    }
  };

  useEffect(() => {
    if (!open) return;
    setFiles([]);
    setError('');
    if (warnings.length) {
      setPhase('check');
      useEditor.getState().setHighlight(warnings.map((w) => refKey(w.ref)));
    } else render();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = () => {
    useEditor.getState().setHighlight([]);
    onClose();
  };

  const share = async () => {
    try {
      await navigator.share({ files, title: name });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toast.error('Sharing failed: ' + (e as Error).message);
    }
  };

  const base = (name || 'carousel').replace(/[^\w\- ]+/g, '').trim() || 'carousel';
  const canShare = files.length > 0 && canShareFiles(files);

  return (
    <Modal open={open} onClose={close} title="Export" wide>
      {phase === 'check' && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="flex items-center gap-2 text-amber-300">
            <Icon name="warn" /> {warnings.length} frame{warnings.length > 1 ? 's are' : ' is'} enlarged beyond the photo's resolution (highlighted in red):
          </p>
          <ul className="list-inside list-disc text-ink-300">
            {warnings.map((w) => (
              <li key={refKey(w.ref)}>upscaled {w.factor.toFixed(2)}× — may look soft</li>
            ))}
          </ul>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>
              Go back and fix
            </Button>
            <Button variant="primary" onClick={render}>
              Export anyway
            </Button>
          </div>
        </div>
      )}
      {phase === 'rendering' && (
        <div className="flex flex-col gap-3 text-sm text-ink-300">
          <p className="flex items-center gap-2">
            <Spinner /> Rendering {doc?.slideCount} slides at full resolution…
          </p>
          <div className="h-2 overflow-hidden rounded-full bg-ink-700">
            <div className="h-full bg-coral-500 transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
        </div>
      )}
      {phase === 'error' && <p className="text-sm text-red-300">Export failed: {error}</p>}
      {phase === 'ready' && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-2">
            {canShare && (
              <Button variant={touch ? 'primary' : 'subtle'} onClick={share}>
                <Icon name="share" className="h-4 w-4" /> Save to Photos / Share
              </Button>
            )}
            <Button variant={touch && canShare ? 'subtle' : 'primary'} onClick={async () => downloadBlob(await zipFiles(files), `${base}.zip`)}>
              <Icon name="download" className="h-4 w-4" /> Download ZIP
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {files.map((f, i) => (
              <button key={f.name} className="group relative overflow-hidden rounded-lg bg-ink-800" onClick={() => downloadBlob(f, f.name)} title={`Download ${f.name}`}>
                <img src={urls[i]} alt={f.name} className="w-full" />
                <span className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-black/60 px-2 py-1 text-xs">
                  {f.name}
                  <Icon name="download" className="h-3.5 w-3.5" />
                </span>
              </button>
            ))}
          </div>
          <p className="text-xs text-ink-400">JPEG, quality 92, sRGB. Post the files in order (01, 02, …) as one Instagram carousel.</p>
        </div>
      )}
    </Modal>
  );
}
