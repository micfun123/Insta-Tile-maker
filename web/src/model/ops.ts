import { layerBounds, rectCenter, slideAspect, slideAt, spansSeam } from './geometry';
import { mapFrames } from './layoutTree';
import { newId } from './ids';
import type { Layer, LayoutLayer, LayoutNode, ProjectDoc } from './types';
import { DEFAULT_CROP, MAX_SLIDES, MIN_SLIDES, SCHEMA_VERSION } from './types';
import type { Ratio } from './types';

export function emptyDoc(ratio: Ratio = '4:5', slideCount = 3): ProjectDoc {
  return {
    schemaVersion: SCHEMA_VERSION,
    ratio,
    slideCount,
    background: { color: '#ffffff', blurImage: null },
    layers: [],
    tray: [],
  };
}

export interface OpResult {
  doc: ProjectDoc;
  /** Layers that could not follow the operation (they span a seam). */
  stayed: string[];
}

/**
 * Moves slide `from` to position `to`. Layers move with the slide containing
 * their centre; layers spanning a seam stay where they are.
 */
export function moveSlide(doc: ProjectDoc, from: number, to: number): OpResult {
  const n = doc.slideCount;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return { doc, stayed: [] };
  const order = Array.from({ length: n }, (_, i) => i);
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  const newIndex = new Array<number>(n);
  order.forEach((old, pos) => (newIndex[old] = pos));
  const a = slideAspect(doc.ratio);
  const stayed: string[] = [];
  const layers = doc.layers.map((l) => {
    const b = layerBounds(l);
    if (spansSeam(b, doc.ratio)) {
      if (newIndex.some((p, old) => p !== old)) stayed.push(l.id);
      return l;
    }
    const s = slideAt(rectCenter(b).x, doc.ratio, n);
    const dx = (newIndex[s] - s) * a;
    return dx ? ({ ...l, x: l.x + dx } as Layer) : l;
  });
  return { doc: { ...doc, layers }, stayed };
}

/** Inserts an empty slide at index `at`, shifting later content right. */
export function addSlide(doc: ProjectDoc, at = doc.slideCount): OpResult {
  if (doc.slideCount >= MAX_SLIDES) return { doc, stayed: [] };
  const a = slideAspect(doc.ratio);
  const seam = at * a;
  const stayed: string[] = [];
  const layers = doc.layers.map((l) => {
    const b = layerBounds(l);
    if (b.x >= seam - 1e-9) return { ...l, x: l.x + a } as Layer;
    if (b.x + b.w > seam + 1e-9) stayed.push(l.id);
    return l;
  });
  return { doc: { ...doc, slideCount: doc.slideCount + 1, layers }, stayed };
}

/** Deletes slide i: removes layers inside it and shifts later content left. */
export function deleteSlide(doc: ProjectDoc, i: number): OpResult {
  if (doc.slideCount <= MIN_SLIDES || i < 0 || i >= doc.slideCount) return { doc, stayed: [] };
  const a = slideAspect(doc.ratio);
  const left = i * a;
  const right = left + a;
  const stayed: string[] = [];
  const layers: Layer[] = [];
  for (const l of doc.layers) {
    const b = layerBounds(l);
    const tol = 1e-9;
    if (b.x >= left - tol && b.x + b.w <= right + tol) continue; // inside the slide
    if (b.x >= right - tol) layers.push({ ...l, x: l.x - a } as Layer);
    else {
      if (b.x + b.w > left + tol) stayed.push(l.id);
      layers.push(l);
    }
  }
  return { doc: { ...doc, slideCount: doc.slideCount - 1, layers }, stayed };
}

export function setSlideCount(doc: ProjectDoc, count: number): ProjectDoc {
  return { ...doc, slideCount: Math.min(MAX_SLIDES, Math.max(MIN_SLIDES, Math.round(count))) };
}

/**
 * Changes the aspect ratio. Layers keep their position relative to their
 * slide (x is rescaled by the slide-width change).
 */
export function setRatio(doc: ProjectDoc, ratio: Ratio): ProjectDoc {
  const k = slideAspect(ratio) / slideAspect(doc.ratio);
  if (k === 1) return doc;
  return {
    ...doc,
    ratio,
    layers: doc.layers.map((l) => ({ ...l, x: l.x * k, w: l.type === 'text' ? l.w : l.w * k }) as Layer),
  };
}

export interface LayoutPreset {
  key: string;
  name: string;
  group: '1-slide' | '2-slide' | '3-slide' | 'mixed';
  span: number;
  gutter: number;
  margin: number;
  build: () => LayoutNode;
}

/** Inserts a layout block starting at slide `at`, adding slides if it runs past the end. */
export function insertLayout(doc: ProjectDoc, preset: LayoutPreset, at: number): { doc: ProjectDoc; layerId: string } {
  const span = Math.min(preset.span, MAX_SLIDES);
  let start = Math.max(0, at);
  let count = doc.slideCount;
  if (start + span > count) count = Math.min(MAX_SLIDES, start + span);
  if (start + span > count) start = count - span;
  const a = slideAspect(doc.ratio);
  const layer: LayoutLayer = {
    id: newId('L'),
    type: 'layout',
    x: start * a,
    y: 0,
    w: span * a,
    h: 1,
    rotation: 0,
    gutter: preset.gutter,
    margin: preset.margin,
    cornerRadius: 0,
    root: preset.build(),
  };
  return { doc: { ...doc, slideCount: count, layers: [...doc.layers, layer] }, layerId: layer.id };
}

export function updateLayer(doc: ProjectDoc, id: string, patch: Partial<Layer>): ProjectDoc {
  return { ...doc, layers: doc.layers.map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l)) };
}

export function deleteLayer(doc: ProjectDoc, id: string): ProjectDoc {
  return { ...doc, layers: doc.layers.filter((l) => l.id !== id) };
}

function reId(node: LayoutNode): LayoutNode {
  if (node.kind === 'frame') return { ...node, id: newId('f') };
  return { ...node, id: newId('s'), children: node.children.map(reId) };
}

export function duplicateLayer(doc: ProjectDoc, id: string): { doc: ProjectDoc; newId: string | null } {
  const idx = doc.layers.findIndex((l) => l.id === id);
  if (idx < 0) return { doc, newId: null };
  const src = doc.layers[idx];
  const copy = { ...structuredClone(src), id: newId('L'), x: src.x + 0.03, y: src.y + 0.03 } as Layer;
  if (copy.type === 'layout') copy.root = reId(copy.root);
  const layers = [...doc.layers];
  layers.splice(idx + 1, 0, copy);
  return { doc: { ...doc, layers }, newId: copy.id };
}

/** Moves a layer one step up (+1) or down (-1) in z-order. */
export function shiftZ(doc: ProjectDoc, id: string, dir: 1 | -1): ProjectDoc {
  const i = doc.layers.findIndex((l) => l.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= doc.layers.length) return doc;
  const layers = [...doc.layers];
  [layers[i], layers[j]] = [layers[j], layers[i]];
  return { ...doc, layers };
}

export function addToTray(doc: ProjectDoc, hashes: string[]): ProjectDoc {
  const set = new Set(doc.tray);
  const add = hashes.filter((h) => !set.has(h) && (set.add(h), true));
  return add.length ? { ...doc, tray: [...doc.tray, ...add] } : doc;
}

export function removeFromTray(doc: ProjectDoc, hash: string): ProjectDoc {
  return { ...doc, tray: doc.tray.filter((h) => h !== hash) };
}

/** Clears every image reference to `hash` (frames and background). */
export function clearImage(doc: ProjectDoc, hash: string): ProjectDoc {
  return {
    ...doc,
    background: doc.background.blurImage === hash ? { ...doc.background, blurImage: null } : doc.background,
    layers: doc.layers.map((l) => {
      if (l.type === 'image' && l.imageHash === hash) return { ...l, imageHash: null, crop: { ...DEFAULT_CROP } };
      if (l.type === 'layout')
        return { ...l, root: mapFrames(l.root, (f) => (f.imageHash === hash ? { ...f, imageHash: null, crop: { ...DEFAULT_CROP } } : f)) };
      return l;
    }),
  };
}
