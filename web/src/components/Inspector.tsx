import { imageUrl } from '../api/client';
import { getFrame, placeImage, setFrame } from '../model/frames';
import { layerBounds, slideAspect, unitPx } from '../model/geometry';
import { removeFrame, splitFrame } from '../model/layoutTree';
import { deleteLayer, duplicateLayer, setRatio, setSlideCount, shiftZ, updateLayer } from '../model/ops';
import { newId } from '../model/ids';
import type { FontStyle, Layer, LayoutLayer, ProjectDoc, Ratio, TextLayer } from '../model/types';
import { DEFAULT_CROP, MAX_SLIDES } from '../model/types';
import { useEditor } from '../store/editor';
import { Icon } from './ui';

export const FONTS = [
  { label: 'Inter / System', value: 'Inter, system-ui, sans-serif' },
  { label: 'Helvetica', value: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Times', value: "'Times New Roman', Times, serif" },
  { label: 'Courier', value: "'Courier New', Courier, monospace" },
  { label: 'Impact', value: "Impact, 'Arial Black', sans-serif" },
  { label: 'Trebuchet', value: "'Trebuchet MS', sans-serif" },
];

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-xs text-ink-300">
      <span className="font-medium uppercase tracking-wide">{label}</span>
      {children}
    </label>
  );
}

function Slider({ value, min, max, step = 1, onChange, suffix = 'px' }: { value: number; min: number; max: number; step?: number; onChange: (v: number, final: boolean) => void; suffix?: string }) {
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        className="h-8 flex-1 accent-coral-500"
        onPointerDown={() => useEditor.getState().beginGesture()}
        onChange={(e) => onChange(Number(e.target.value), false)}
        onPointerUp={() => useEditor.getState().endGesture()}
        onKeyUp={() => useEditor.getState().endGesture()}
      />
      <span className="w-14 text-right tabular-nums text-ink-100">
        {Math.round(value * 100) / 100}
        {suffix}
      </span>
    </div>
  );
}

const input = 'h-10 rounded-lg bg-ink-700 px-3 text-sm text-ink-100 outline-none focus:ring-2 focus:ring-coral-500';
const live = (fn: (d: ProjectDoc) => ProjectDoc) => useEditor.getState().live(fn);
const commit = (fn: (d: ProjectDoc) => ProjectDoc) => useEditor.getState().commit(fn);

export function Inspector() {
  const doc = useEditor((s) => s.doc)!;
  const selectedId = useEditor((s) => s.selectedId);
  const selectedFrame = useEditor((s) => s.selectedFrame);
  const cropTarget = useEditor((s) => s.cropTarget);
  const overlays = useEditor((s) => s.overlays);
  const layer = doc.layers.find((l) => l.id === selectedId) ?? null;

  if (!layer) return <ProjectPanel doc={doc} overlays={overlays} />;

  const actions = (
    <div className="flex flex-wrap gap-1 border-t border-white/5 pt-3">
      <ActionBtn icon="copy" label="Duplicate (⌘D)" onClick={() => {
        const st = useEditor.getState();
        let id: string | null = null;
        st.commit((d) => {
          const r = duplicateLayer(d, layer.id);
          id = r.newId;
          return r.doc;
        });
        if (id) st.select(id);
      }} />
      <ActionBtn icon="front" label="Bring forward (])" onClick={() => commit((d) => shiftZ(d, layer.id, 1))} />
      <ActionBtn icon="backward" label="Send backward ([)" onClick={() => commit((d) => shiftZ(d, layer.id, -1))} />
      <ActionBtn icon="trash" label="Delete" onClick={() => (commit((d) => deleteLayer(d, layer.id)), useEditor.getState().select(null))} />
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold capitalize">{layer.type === 'layout' ? 'Layout block' : layer.type === 'image' ? (layer.imageHash ? 'Photo frame' : 'Empty frame') : layer.type}</h3>
      {layer.type === 'image' && (
        <>
          <FrameControls doc={doc} refr={{ layerId: layer.id }} cropping={!!cropTarget} />
          <Field label="Corner radius">
            <Slider value={layer.cornerRadius} min={0} max={300} onChange={(v) => live((d) => updateLayer(d, layer.id, { cornerRadius: v }))} />
          </Field>
          <Field label="Rotation">
            <Slider value={Math.round(layer.rotation)} min={-180} max={180} suffix="°" onChange={(v) => live((d) => updateLayer(d, layer.id, { rotation: v }))} />
          </Field>
        </>
      )}
      {layer.type === 'layout' && <LayoutControls l={layer} doc={doc} frameId={selectedFrame?.layerId === layer.id ? (selectedFrame.nodeId ?? null) : null} cropping={!!cropTarget} />}
      {layer.type === 'text' && <TextControls l={layer} />}
      {layer.type === 'rect' && (
        <>
          <Field label="Fill">
            <input type="color" className="h-10 w-full rounded-lg bg-ink-700" value={layer.fill} onChange={(e) => live((d) => updateLayer(d, layer.id, { fill: e.target.value }))} onBlur={() => commit((d) => d)} />
          </Field>
          <Field label="Corner radius">
            <Slider value={layer.cornerRadius} min={0} max={300} onChange={(v) => live((d) => updateLayer(d, layer.id, { cornerRadius: v }))} />
          </Field>
        </>
      )}
      <SeamNote doc={doc} layer={layer} />
      {actions}
    </div>
  );
}

function SeamNote({ doc, layer }: { doc: ProjectDoc; layer: Layer }) {
  const b = layerBounds(layer);
  const a = slideAspect(doc.ratio);
  const first = Math.floor(b.x / a) + 1;
  const last = Math.floor((b.x + b.w - 1e-6) / a) + 1;
  return <p className="text-xs text-ink-400">{first === last ? `On slide ${first}` : `Spans slides ${Math.max(1, first)}–${Math.min(doc.slideCount, last)}`}</p>;
}

function ActionBtn({ icon, label, onClick }: { icon: string; label: string; onClick: () => void }) {
  return (
    <button title={label} aria-label={label} onClick={onClick} className="flex h-10 flex-1 items-center justify-center rounded-lg bg-ink-700 hover:bg-ink-600">
      <Icon name={icon} className="h-4 w-4" />
    </button>
  );
}

function FrameControls({ doc, refr, cropping }: { doc: ProjectDoc; refr: { layerId: string; nodeId?: string }; cropping: boolean }) {
  const f = getFrame(doc, refr);
  if (!f) return null;
  if (!f.imageHash) return <p className="text-sm text-ink-300">Drag a photo from the tray onto this frame, or tap a tray photo while it is selected.</p>;
  const st = useEditor.getState();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <img src={imageUrl(f.imageHash, true)} alt="" className="h-14 w-14 rounded-lg object-cover" />
        <div className="flex flex-1 flex-col gap-1.5">
          <button className={`h-9 rounded-lg text-sm ${cropping ? 'bg-coral-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`} onClick={() => st.setCrop(cropping ? null : refr)}>
            {cropping ? 'Done cropping' : 'Crop / reposition'}
          </button>
          <div className="flex gap-1.5">
            <button className="h-9 flex-1 rounded-lg bg-ink-700 text-xs hover:bg-ink-600" onClick={() => commit((d) => setFrame(d, refr, { crop: { ...DEFAULT_CROP } }))}>
              Reset crop
            </button>
            <button className="h-9 flex-1 rounded-lg bg-ink-700 text-xs hover:bg-ink-600" onClick={() => commit((d) => placeImage(d, refr, null))}>
              Remove photo
            </button>
          </div>
        </div>
      </div>
      {cropping && <p className="text-xs text-ink-400">Drag to pan · scroll or pinch to zoom · Esc when done</p>}
      <button className="h-9 rounded-lg bg-ink-700 text-xs hover:bg-ink-600" onClick={() => commit((d) => ({ ...d, background: { ...d.background, blurImage: f.imageHash } }))}>
        Use as blurred background
      </button>
    </div>
  );
}

function LayoutControls({ l, doc, frameId, cropping }: { l: LayoutLayer; doc: ProjectDoc; frameId: string | null; cropping: boolean }) {
  return (
    <>
      {frameId && (
        <div className="flex flex-col gap-2 rounded-xl bg-ink-800 p-3">
          <span className="text-xs font-medium uppercase tracking-wide text-ink-300">Selected cell</span>
          <FrameControls doc={doc} refr={{ layerId: l.id, nodeId: frameId }} cropping={cropping} />
          <div className="flex gap-1.5">
            <button className="h-9 flex-1 rounded-lg bg-ink-700 text-xs hover:bg-ink-600" onClick={() => commit((d) => updateLayer(d, l.id, { root: splitFrame(l.root, frameId, 'row', () => newId('f')) }))}>
              Split ↔
            </button>
            <button className="h-9 flex-1 rounded-lg bg-ink-700 text-xs hover:bg-ink-600" onClick={() => commit((d) => updateLayer(d, l.id, { root: splitFrame(l.root, frameId, 'col', () => newId('f')) }))}>
              Split ↕
            </button>
            <button
              className="h-9 flex-1 rounded-lg bg-ink-700 text-xs hover:bg-ink-600"
              onClick={() => {
                const root = removeFrame(l.root, frameId);
                commit((d) => (root ? updateLayer(d, l.id, { root }) : deleteLayer(d, l.id)));
                useEditor.getState().select(root ? l.id : null);
              }}
            >
              Remove cell
            </button>
          </div>
        </div>
      )}
      <Field label="Gutter">
        <Slider value={l.gutter} min={0} max={60} onChange={(v) => live((d) => updateLayer(d, l.id, { gutter: v }))} />
      </Field>
      <Field label="Outer margin">
        <Slider value={l.margin} min={0} max={240} onChange={(v) => live((d) => updateLayer(d, l.id, { margin: v }))} />
      </Field>
      <Field label="Corner radius">
        <Slider value={l.cornerRadius} min={0} max={120} onChange={(v) => live((d) => updateLayer(d, l.id, { cornerRadius: v }))} />
      </Field>
      <p className="text-xs text-ink-400">Drag dividers to resize neighbouring frames. Drag a photo onto another frame to swap. Use the round handle to move the block.</p>
    </>
  );
}

function TextControls({ l }: { l: TextLayer }) {
  const set = (patch: Partial<TextLayer>) => commit((d) => updateLayer(d, l.id, patch as Partial<Layer>));
  const bold = l.fontStyle.includes('bold');
  const italic = l.fontStyle.includes('italic');
  const style = (b: boolean, i: boolean): FontStyle => (b && i ? 'bold italic' : b ? 'bold' : i ? 'italic' : 'normal');
  return (
    <>
      <Field label="Text">
        <textarea
          id="text-editor"
          className={`${input} h-24 py-2`}
          value={l.text}
          onFocus={() => useEditor.getState().beginGesture()}
          onBlur={() => useEditor.getState().endGesture()}
          onChange={(e) => live((d) => updateLayer(d, l.id, { text: e.target.value } as Partial<Layer>))}
        />
      </Field>
      <Field label="Font">
        <select className={input} value={l.fontFamily} onChange={(e) => set({ fontFamily: e.target.value })}>
          {FONTS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Size">
        <Slider value={Math.round(l.fontSize * 1350)} min={12} max={400} onChange={(v) => live((d) => updateLayer(d, l.id, { fontSize: v / 1350 } as Partial<Layer>))} />
      </Field>
      <div className="flex gap-2">
        <input type="color" aria-label="Text colour" className="h-10 w-14 rounded-lg bg-ink-700" value={l.color} onChange={(e) => live((d) => updateLayer(d, l.id, { color: e.target.value } as Partial<Layer>))} onBlur={() => commit((d) => d)} />
        <button className={`h-10 w-10 rounded-lg font-bold ${bold ? 'bg-coral-500' : 'bg-ink-700'}`} onClick={() => set({ fontStyle: style(!bold, italic) })}>
          B
        </button>
        <button className={`h-10 w-10 rounded-lg italic ${italic ? 'bg-coral-500' : 'bg-ink-700'}`} onClick={() => set({ fontStyle: style(bold, !italic) })}>
          I
        </button>
        {(['left', 'center', 'right'] as const).map((a) => (
          <button key={a} className={`h-10 flex-1 rounded-lg text-xs capitalize ${l.align === a ? 'bg-coral-500' : 'bg-ink-700'}`} onClick={() => set({ align: a })}>
            {a}
          </button>
        ))}
      </div>
    </>
  );
}

function ProjectPanel({ doc, overlays }: { doc: ProjectDoc; overlays: ReturnType<typeof useEditor.getState>['overlays'] }) {
  const toggle = useEditor((s) => s.toggleOverlay);
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold">Carousel</h3>
      <Field label="Aspect ratio">
        <div className="flex gap-1.5">
          {(['1:1', '4:5', '3:4'] as Ratio[]).map((r) => (
            <button key={r} className={`h-10 flex-1 rounded-lg text-sm ${doc.ratio === r ? 'bg-coral-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`} onClick={() => commit((d) => setRatio(d, r))}>
              {r}
            </button>
          ))}
        </div>
      </Field>
      <Field label={`Slides (${doc.slideCount})`}>
        <Slider value={doc.slideCount} min={1} max={MAX_SLIDES} suffix="" onChange={(v) => live((d) => setSlideCount(d, v))} />
      </Field>
      <Field label="Background">
        <div className="flex items-center gap-2">
          <input type="color" aria-label="Background colour" className="h-10 w-14 rounded-lg bg-ink-700" value={doc.background.color} onChange={(e) => live((d) => ({ ...d, background: { ...d.background, color: e.target.value } }))} onBlur={() => commit((d) => d)} />
          {doc.background.blurImage ? (
            <>
              <img src={imageUrl(doc.background.blurImage, true)} alt="" className="h-10 w-10 rounded-lg object-cover blur-[2px]" />
              <button className="h-10 flex-1 rounded-lg bg-ink-700 text-xs hover:bg-ink-600" onClick={() => commit((d) => ({ ...d, background: { ...d.background, blurImage: null } }))}>
                Remove blurred photo
              </button>
            </>
          ) : (
            <span className="text-xs text-ink-400">Select a photo frame → “Use as blurred background”</span>
          )}
        </div>
      </Field>
      <Field label="Overlays">
        <div className="flex flex-col gap-1.5">
          {(
            [
              ['dividers', 'Slide dividers & numbers'],
              ['safeZones', 'Safe zones'],
              ['profileGrid', '3:4 profile-grid crop (slide 1)'],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex h-9 items-center gap-2 text-sm text-ink-100">
              <input type="checkbox" className="h-4 w-4 accent-coral-500" checked={overlays[k]} onChange={() => toggle(k)} />
              {label}
            </label>
          ))}
        </div>
      </Field>
      <p className="text-xs text-ink-400">
        Export size {Math.round(slideAspect(doc.ratio) * unitPx(doc.ratio))}×{unitPx(doc.ratio)} px per slide.
      </p>
    </div>
  );
}
