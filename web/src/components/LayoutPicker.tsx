import { useMemo, useState } from 'react';
import { slideAspect, unitPx } from '../model/geometry';
import { computeLayout } from '../model/layoutTree';
import { LAYOUT_PRESETS, PRESET_GROUPS } from '../model/layouts';
import { insertLayout, type LayoutPreset } from '../model/ops';
import type { Ratio } from '../model/types';
import { MAX_SLIDES } from '../model/types';
import { useEditor } from '../store/editor';
import { canvasBridge } from '../store/drag';
import { Sheet } from './ui';

function PresetPreview({ preset, ratio }: { preset: LayoutPreset; ratio: Ratio }) {
  const a = slideAspect(ratio);
  const root = useMemo(() => preset.build(), [preset]);
  const { frames } = computeLayout({ x: 0, y: 0, w: preset.span * a, h: 1, gutter: Math.max(preset.gutter, 18), margin: preset.margin, root }, unitPx(ratio));
  const W = preset.span * a;
  return (
    <svg viewBox={`0 0 ${W} 1`} className="h-16 w-auto" preserveAspectRatio="xMidYMid meet">
      <rect width={W} height={1} fill="#f2efe9" />
      {frames.map((f) => (
        <rect key={f.node.id} x={f.rect.x} y={f.rect.y} width={f.rect.w} height={f.rect.h} fill="#ff8a6b" opacity={0.85} />
      ))}
      {Array.from({ length: preset.span - 1 }, (_, i) => (
        <line key={i} x1={(i + 1) * a} x2={(i + 1) * a} y1={0} y2={1} stroke="#16151a" strokeWidth={0.012} strokeDasharray="0.04 0.03" />
      ))}
    </svg>
  );
}

export function LayoutPicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ratio = useEditor((s) => s.doc?.ratio ?? '4:5');
  const count = useEditor((s) => s.doc?.slideCount ?? 1);
  const focus = useEditor((s) => s.focusSlide);
  const [where, setWhere] = useState<'current' | 'end'>('current');

  const insert = (p: LayoutPreset) => {
    const st = useEditor.getState();
    if (!st.doc) return;
    const at = where === 'end' ? st.doc.slideCount : st.focusSlide;
    let layerId = '';
    st.commit((d) => {
      const r = insertLayout(d, p, at);
      layerId = r.layerId;
      return r.doc;
    });
    st.select(layerId);
    onClose();
    setTimeout(() => canvasBridge.scrollToSlide(Math.min(at, MAX_SLIDES - 1)), 50);
  };

  return (
    <Sheet open={open} onClose={onClose} title="Add a layout">
      <div className="mb-4 flex gap-1.5 text-sm">
        <button className={`h-9 rounded-lg px-3 ${where === 'current' ? 'bg-coral-500 text-white' : 'bg-ink-700'}`} onClick={() => setWhere('current')}>
          At slide {focus + 1}
        </button>
        <button className={`h-9 rounded-lg px-3 ${where === 'end' ? 'bg-coral-500 text-white' : 'bg-ink-700'}`} onClick={() => setWhere('end')} disabled={count >= MAX_SLIDES}>
          Append new slides
        </button>
      </div>
      {PRESET_GROUPS.map((g) => (
        <section key={g.key} className="mb-5">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">{g.label}</h3>
          <div className="flex flex-wrap gap-3">
            {LAYOUT_PRESETS.filter((p) => p.group === g.key).map((p) => (
              <button key={p.key} onClick={() => insert(p)} className="flex flex-col items-center gap-1.5 rounded-xl bg-ink-800 p-2.5 hover:bg-ink-700 focus:outline-none focus:ring-2 focus:ring-coral-500" title={`${p.name} (${p.span} slide${p.span > 1 ? 's' : ''})`}>
                <PresetPreview preset={p} ratio={ratio} />
                <span className="text-xs text-ink-300">{p.name}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </Sheet>
  );
}
