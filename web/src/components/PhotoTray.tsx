import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { imageUrl } from '../api/client';
import { fillFromTray, hitTestFrame, placeImage, shuffleFrames, usedHashes } from '../model/frames';
import { addToTray, removeFromTray } from '../model/ops';
import { ACCEPT_ATTR, uploadFiles } from '../lib/upload';
import { useEditor } from '../store/editor';
import { canvasBridge, useDrag } from '../store/drag';
import { useImages } from '../store/session';
import { useGPhotos } from '../store/gphotos';
import { toast } from '../store/toast';
import { Icon, Spinner } from './ui';

export function addHashesToTray(hashes: string[]) {
  useEditor.getState().live((d) => addToTray(d, hashes));
}

interface Ghost {
  hash: string;
  x: number;
  y: number;
}

/** Drops a tray photo onto the canvas frame under (x, y). */
function dropAt(hash: string, x: number, y: number) {
  useDrag.getState().setDropTarget(null);
  const p = canvasBridge.clientToUnits(x, y);
  const st = useEditor.getState();
  if (!p || !st.doc) return;
  const hit = hitTestFrame(st.doc, p.x, p.y);
  if (!hit) return;
  st.commit((d) => placeImage(d, hit.ref, hash));
  st.select(hit.ref.layerId, hit.ref.nodeId ? hit.ref : null);
}

function trackTarget(x: number, y: number) {
  const p = canvasBridge.clientToUnits(x, y);
  const doc = useEditor.getState().doc;
  useDrag.getState().setDropTarget(p && doc ? (hitTestFrame(doc, p.x, p.y)?.ref ?? null) : null);
}

export function PhotoTray() {
  const tray = useEditor((s) => s.doc?.tray ?? []);
  const doc = useEditor((s) => s.doc);
  const selectedFrame = useEditor((s) => s.selectedFrame);
  const selectedId = useEditor((s) => s.selectedId);
  const gphase = useGPhotos((s) => s.phase);
  const used = useMemo(() => (doc ? usedHashes(doc) : new Set<string>()), [doc]);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [uploading, setUploading] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ hash: string; sx: number; sy: number; active: boolean; timer?: ReturnType<typeof setTimeout> } | null>(null);

  // Window-level listeners for an in-progress drag (mouse and touch).
  useEffect(() => {
    const move = (x: number, y: number, e?: Event) => {
      const d = dragRef.current;
      if (!d) return;
      if (!d.active) {
        if (Math.hypot(x - d.sx, y - d.sy) > 6) {
          if (e?.type === 'touchmove') {
            // Moved before the long-press: it's a scroll, not a drag.
            clearTimeout(d.timer);
            dragRef.current = null;
            return;
          }
          d.active = true;
        } else return;
      }
      e?.cancelable && e.preventDefault();
      setGhost({ hash: d.hash, x, y });
      trackTarget(x, y);
    };
    const end = (x: number, y: number) => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      clearTimeout(d.timer);
      setGhost(null);
      if (d.active) dropAt(d.hash, x, y);
    };
    const mm = (e: MouseEvent) => move(e.clientX, e.clientY);
    const mu = (e: MouseEvent) => end(e.clientX, e.clientY);
    const tm = (e: TouchEvent) => move(e.touches[0].clientX, e.touches[0].clientY, e);
    const te = (e: TouchEvent) => end(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
    window.addEventListener('mousemove', mm);
    window.addEventListener('mouseup', mu);
    window.addEventListener('touchmove', tm, { passive: false });
    window.addEventListener('touchend', te);
    window.addEventListener('touchcancel', te);
    return () => {
      window.removeEventListener('mousemove', mm);
      window.removeEventListener('mouseup', mu);
      window.removeEventListener('touchmove', tm);
      window.removeEventListener('touchend', te);
      window.removeEventListener('touchcancel', te);
    };
  }, []);

  const onMouseDown = (hash: string) => (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { hash, sx: e.clientX, sy: e.clientY, active: false };
  };
  const onTouchStart = (hash: string) => (e: React.TouchEvent) => {
    const t = e.touches[0];
    const d = { hash, sx: t.clientX, sy: t.clientY, active: false } as NonNullable<typeof dragRef.current>;
    d.timer = setTimeout(() => {
      if (dragRef.current !== d) return;
      d.active = true;
      navigator.vibrate?.(15);
      setGhost({ hash, x: d.sx, y: d.sy });
    }, 350);
    dragRef.current = d;
  };

  const onClickPhoto = (hash: string) => {
    // Tap-to-place into the selected frame.
    const st = useEditor.getState();
    const ref = selectedFrame ?? (selectedId && st.doc?.layers.find((l) => l.id === selectedId)?.type === 'image' ? { layerId: selectedId } : null);
    if (ref) st.commit((d) => placeImage(d, ref, hash));
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = [...files];
    setUploading((n) => n + list.length);
    await uploadFiles(
      list,
      (info) => {
        useImages.getState().add(info);
        addHashesToTray([info.hash]);
        setUploading((n) => n - 1);
      },
      (msg) => {
        toast.error(msg);
        setUploading((n) => n - 1);
      },
    );
  };

  const fill = () => {
    const st = useEditor.getState();
    if (!st.doc) return;
    const res = fillFromTray(st.doc);
    if (!res.filled) toast.info('No empty frames or no unused photos');
    else st.commit(() => res.doc);
  };

  const startImport = () => useGPhotos.getState().start(addHashesToTray);

  return (
    <div className="flex flex-col gap-2 border-t border-white/5 bg-ink-850 px-3 pb-2 pt-2">
      <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
        <span className="mr-1 shrink-0 text-xs font-semibold uppercase tracking-wide text-ink-400">Photos · {tray.length}</span>
        <button className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-ink-700 px-3 text-xs font-medium hover:bg-ink-600" onClick={() => fileRef.current?.click()}>
          {uploading > 0 ? <Spinner className="h-4 w-4" /> : <Icon name="upload" className="h-4 w-4" />}
          {uploading > 0 ? `Uploading ${uploading}…` : 'Upload'}
        </button>
        <button className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-ink-700 px-3 text-xs font-medium hover:bg-ink-600" onClick={startImport}>
          {gphase === 'picking' || gphase === 'importing' ? <Spinner className="h-4 w-4" /> : <Icon name="photos" className="h-4 w-4" />}
          Import from Google Photos
        </button>
        <span className="flex-1" />
        <button className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium hover:bg-white/10" onClick={fill} title="Fill empty frames in reading order">
          <Icon name="fill" className="h-4 w-4" /> Fill
        </button>
        <button className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium hover:bg-white/10" onClick={() => useEditor.getState().commit((d) => shuffleFrames(d))} title="Shuffle placed photos">
          <Icon name="shuffle" className="h-4 w-4" /> Shuffle
        </button>
        <input ref={fileRef} type="file" multiple accept={ACCEPT_ATTR} className="hidden" onChange={(e) => (onFiles(e.target.files), (e.target.value = ''))} />
      </div>
      <div className="flex h-20 gap-2 overflow-x-auto pb-1 no-scrollbar" data-testid="tray">
        {tray.length === 0 && (
          <button className="flex h-full w-full items-center justify-center rounded-xl border border-dashed border-ink-600 text-sm text-ink-400" onClick={() => fileRef.current?.click()}>
            Upload photos or import from Google Photos, then drag them onto frames
          </button>
        )}
        {tray.map((h) => (
          <div key={h} className="group relative h-full shrink-0 select-none" style={{ touchAction: 'pan-x' }}>
            <img
              src={imageUrl(h, true)}
              alt=""
              draggable={false}
              onMouseDown={onMouseDown(h)}
              onTouchStart={onTouchStart(h)}
              onClick={() => onClickPhoto(h)}
              onContextMenu={(e) => e.preventDefault()}
              className={`h-full w-auto min-w-12 cursor-grab rounded-lg object-cover ring-2 ${used.has(h) ? 'opacity-55 ring-transparent' : 'ring-transparent hover:ring-coral-400'}`}
              style={{ WebkitTouchCallout: 'none' }}
            />
            {used.has(h) && <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/70 px-1 text-[10px]">used</span>}
            <button
              aria-label="Remove from tray"
              className="absolute -right-1 -top-1 hidden h-6 w-6 items-center justify-center rounded-full bg-black/80 text-xs group-hover:flex"
              onClick={() => useEditor.getState().live((d) => removeFromTray(d, h))}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      {ghost &&
        createPortal(
          <img src={imageUrl(ghost.hash, true)} alt="" className="pointer-events-none fixed z-[70] h-20 w-20 -translate-x-1/2 -translate-y-1/2 rounded-lg object-cover opacity-85 shadow-2xl ring-2 ring-coral-500" style={{ left: ghost.x, top: ghost.y }} />,
          document.body,
        )}
    </div>
  );
}
