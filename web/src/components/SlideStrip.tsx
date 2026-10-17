import { useState } from 'react';
import { addSlide, deleteSlide, moveSlide, type OpResult } from '../model/ops';
import { MAX_SLIDES } from '../model/types';
import { useEditor } from '../store/editor';
import { canvasBridge } from '../store/drag';
import { toast } from '../store/toast';
import { Icon } from './ui';

function apply(fn: (d: NonNullable<ReturnType<typeof useEditor.getState>['doc']>) => OpResult) {
  const st = useEditor.getState();
  if (!st.doc) return;
  const res = fn(st.doc);
  if (res.doc === st.doc) return;
  st.commit(() => res.doc);
  if (res.stayed.length) {
    toast.warn(`${res.stayed.length} layer${res.stayed.length > 1 ? 's span' : ' spans'} a seam and stayed in place — check the layout.`);
    st.setHighlight(res.stayed);
    setTimeout(() => useEditor.getState().setHighlight([]), 2500);
  }
}

/** Slide reorder strip: drag (desktop) or arrow buttons (touch) to reorder. */
export function SlideStrip() {
  const count = useEditor((s) => s.doc?.slideCount ?? 0);
  const ratio = useEditor((s) => s.doc?.ratio ?? '4:5');
  const focus = useEditor((s) => s.focusSlide);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [w, h] = ratio === '1:1' ? [28, 28] : ratio === '4:5' ? [26, 32] : [24, 32];

  return (
    <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-1.5 no-scrollbar">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex shrink-0 items-center">
          {i === focus && count > 1 && (
            <button aria-label="Move slide left" disabled={i === 0} className="h-8 w-6 text-ink-300 disabled:opacity-20" onClick={() => apply((d) => moveSlide(d, i, i - 1))}>
              <Icon name="left" className="h-4 w-4" />
            </button>
          )}
          <button
            draggable
            onDragStart={(e) => {
              setDragFrom(i);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(i);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={(e) => {
              e.preventDefault();
              if (dragFrom !== null) apply((d) => moveSlide(d, dragFrom, i));
              setDragFrom(null);
              setOver(null);
            }}
            onDragEnd={() => (setDragFrom(null), setOver(null))}
            onClick={() => canvasBridge.scrollToSlide(i)}
            className={`flex items-center justify-center rounded-md text-xs font-semibold transition-colors ${i === focus ? 'bg-coral-500 text-white' : 'bg-ink-700 text-ink-300 hover:bg-ink-600'} ${over === i && dragFrom !== i ? 'ring-2 ring-coral-300' : ''}`}
            style={{ width: w, height: h }}
            title={`Slide ${i + 1} — drag to reorder`}
          >
            {i + 1}
          </button>
          {i === focus && count > 1 && (
            <button aria-label="Move slide right" disabled={i === count - 1} className="h-8 w-6 text-ink-300 disabled:opacity-20" onClick={() => apply((d) => moveSlide(d, i, i + 1))}>
              <Icon name="right" className="h-4 w-4" />
            </button>
          )}
        </div>
      ))}
      <button aria-label="Add slide" disabled={count >= MAX_SLIDES} className="flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-ink-300 hover:bg-white/10 disabled:opacity-30" onClick={() => apply((d) => addSlide(d, focus + 1))}>
        <Icon name="plus" className="h-4 w-4" /> Slide
      </button>
      <button aria-label="Delete current slide" disabled={count <= 1} className="flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-ink-300 hover:bg-white/10 disabled:opacity-30" onClick={() => apply((d) => deleteSlide(d, focus))}>
        <Icon name="trash" className="h-4 w-4" /> Delete {focus + 1}
      </button>
    </div>
  );
}
