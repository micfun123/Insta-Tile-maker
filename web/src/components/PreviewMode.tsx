import { useEffect, useRef, useState } from 'react';
import { renderSlides } from '../lib/export';
import { exportSize } from '../model/geometry';
import { useEditor } from '../store/editor';
import { metaMap, useImages } from '../store/session';
import { IconButton, Icon, Spinner } from './ui';

/** Phone-frame swipe-through of the rendered slides. */
export function PreviewMode({ onClose }: { onClose: () => void }) {
  const doc = useEditor((s) => s.doc)!;
  const name = useEditor((s) => s.name);
  const byHash = useImages((s) => s.byHash);
  const [urls, setUrls] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    const made: string[] = [];
    renderSlides(doc, metaMap(byHash), { slideHeightPx: Math.min(1100, exportSize(doc.ratio).h), full: true }).then((cs) => {
      if (!live) return;
      for (const c of cs) made.push(c.toDataURL('image/jpeg', 0.85));
      setUrls(made);
    });
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => {
      live = false;
      window.removeEventListener('keydown', k);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const go = (i: number) => {
    const el = scroller.current;
    if (el) el.scrollTo({ left: i * el.clientWidth, behavior: 'smooth' });
  };
  const ratio = exportSize(doc.ratio);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4" role="dialog" aria-label="Preview">
      <IconButton label="Close preview" className="absolute right-3 top-3" onClick={onClose}>
        <Icon name="x" />
      </IconButton>
      <div className="relative flex w-full max-w-[390px] flex-col overflow-hidden rounded-[2.5rem] border-[10px] border-neutral-800 bg-black shadow-2xl">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <div className="h-8 w-8 rounded-full bg-gradient-to-tr from-amber-400 via-coral-500 to-fuchsia-600 p-[2px]">
            <div className="h-full w-full rounded-full bg-neutral-700" />
          </div>
          <span className="text-sm font-semibold text-white">{name || 'your.account'}</span>
        </div>
        <div className="relative" style={{ aspectRatio: `${ratio.w} / ${ratio.h}` }}>
          {urls.length === 0 ? (
            <div className="flex h-full items-center justify-center text-ink-300">
              <Spinner />
            </div>
          ) : (
            <div
              ref={scroller}
              className="flex h-full snap-x snap-mandatory overflow-x-auto no-scrollbar"
              onScroll={(e) => setIndex(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))}
            >
              {urls.map((u, i) => (
                <img key={i} src={u} alt={`Slide ${i + 1}`} className="h-full w-full shrink-0 snap-center object-cover" draggable={false} />
              ))}
            </div>
          )}
          {urls.length > 1 && (
            <span className="absolute right-3 top-3 rounded-full bg-black/60 px-2 py-0.5 text-xs text-white">
              {index + 1}/{urls.length}
            </span>
          )}
          {index > 0 && (
            <button aria-label="Previous slide" className="absolute left-2 top-1/2 hidden h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-black sm:flex" onClick={() => go(index - 1)}>
              <Icon name="left" className="h-4 w-4" />
            </button>
          )}
          {index < urls.length - 1 && (
            <button aria-label="Next slide" className="absolute right-2 top-1/2 hidden h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/80 text-black sm:flex" onClick={() => go(index + 1)}>
              <Icon name="right" className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="flex justify-center gap-1 py-3">
          {urls.map((_, i) => (
            <span key={i} className={`h-1.5 w-1.5 rounded-full ${i === index ? 'bg-sky-400' : 'bg-neutral-600'}`} />
          ))}
        </div>
        <div className="h-16" />
      </div>
    </div>
  );
}
