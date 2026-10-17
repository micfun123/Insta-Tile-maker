import { computeLayout, findNode, mapNode } from './layoutTree';
import { layerBounds, rectCenter, slideAt, toLayerLocal, containsPoint, unitPx } from './geometry';
import type { Crop, FrameNode, FrameRef, ImageLayer, ProjectDoc, Rect } from './types';
import { DEFAULT_CROP } from './types';

export interface FrameInfo {
  ref: FrameRef;
  /** Axis-aligned bounds in strip units. */
  bounds: Rect;
  /** Unrotated frame size in units (what the crop is computed against). */
  w: number;
  h: number;
  imageHash: string | null;
  crop: Crop;
}

export function sameRef(a: FrameRef | null | undefined, b: FrameRef | null | undefined): boolean {
  return !!a && !!b && a.layerId === b.layerId && (a.nodeId ?? null) === (b.nodeId ?? null);
}

export function refKey(r: FrameRef): string {
  return r.nodeId ? `${r.layerId}/${r.nodeId}` : r.layerId;
}

/** Every image-bearing frame, in z-order (bottom to top). */
export function allFrames(doc: ProjectDoc): FrameInfo[] {
  const out: FrameInfo[] = [];
  const u = unitPx(doc.ratio);
  for (const l of doc.layers) {
    if (l.type === 'image') {
      out.push({ ref: { layerId: l.id }, bounds: layerBounds(l), w: l.w, h: l.h, imageHash: l.imageHash, crop: l.crop });
    } else if (l.type === 'layout') {
      for (const f of computeLayout(l, u).frames) {
        out.push({
          ref: { layerId: l.id, nodeId: f.node.id },
          bounds: f.rect,
          w: f.rect.w,
          h: f.rect.h,
          imageHash: f.node.imageHash,
          crop: f.node.crop,
        });
      }
    }
  }
  return out;
}

/**
 * Reading order for a carousel: slide by slide (by frame centre), then top to
 * bottom, then left to right.
 */
export function readingOrder(doc: ProjectDoc, frames: FrameInfo[] = allFrames(doc)): FrameInfo[] {
  const key = (f: FrameInfo) => {
    const c = rectCenter(f.bounds);
    return { slide: slideAt(c.x, doc.ratio, doc.slideCount), top: Math.round(f.bounds.y * 1000), left: f.bounds.x };
  };
  return frames
    .map((f, i) => ({ f, k: key(f), i }))
    .sort((a, b) => a.k.slide - b.k.slide || a.k.top - b.k.top || a.k.left - b.k.left || a.i - b.i)
    .map((e) => e.f);
}

export function getFrame(doc: ProjectDoc, ref: FrameRef): { imageHash: string | null; crop: Crop } | null {
  const l = doc.layers.find((x) => x.id === ref.layerId);
  if (!l) return null;
  if (l.type === 'image' && !ref.nodeId) return { imageHash: l.imageHash, crop: l.crop };
  if (l.type === 'layout' && ref.nodeId) {
    const n = findNode(l.root, ref.nodeId);
    if (n?.kind === 'frame') return { imageHash: n.imageHash, crop: n.crop };
  }
  return null;
}

export function setFrame(doc: ProjectDoc, ref: FrameRef, patch: Partial<Pick<FrameNode, 'imageHash' | 'crop'>>): ProjectDoc {
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.id !== ref.layerId) return l;
      if (l.type === 'image' && !ref.nodeId) return { ...l, ...patch } as ImageLayer;
      if (l.type === 'layout' && ref.nodeId) {
        return { ...l, root: mapNode(l.root, ref.nodeId, (n) => (n.kind === 'frame' ? { ...n, ...patch } : n)) };
      }
      return l;
    }),
  };
}

/** Puts an image into a frame (replacing any existing one) with the crop reset to cover. */
export function placeImage(doc: ProjectDoc, ref: FrameRef, hash: string | null): ProjectDoc {
  return setFrame(doc, ref, { imageHash: hash, crop: { ...DEFAULT_CROP } });
}

/** Swaps two frames' images and resets both crops to cover. */
export function swapFrames(doc: ProjectDoc, a: FrameRef, b: FrameRef): ProjectDoc {
  if (sameRef(a, b)) return doc;
  const fa = getFrame(doc, a);
  const fb = getFrame(doc, b);
  if (!fa || !fb) return doc;
  return placeImage(placeImage(doc, a, fb.imageHash), b, fa.imageHash);
}

/** Fills empty frames in reading order with tray photos not already used. */
export function fillFromTray(doc: ProjectDoc): { doc: ProjectDoc; filled: number } {
  const frames = readingOrder(doc);
  const used = new Set(frames.map((f) => f.imageHash).filter(Boolean));
  const queue = doc.tray.filter((h) => !used.has(h));
  let next = doc;
  let filled = 0;
  for (const f of frames) {
    if (f.imageHash) continue;
    const h = queue.shift();
    if (!h) break;
    next = placeImage(next, f.ref, h);
    filled++;
  }
  return { doc: next, filled };
}

/** Randomly redistributes the photos among the filled frames. */
export function shuffleFrames(doc: ProjectDoc, rng: () => number = Math.random): ProjectDoc {
  const frames = readingOrder(doc).filter((f) => f.imageHash);
  if (frames.length < 2) return doc;
  const hashes = frames.map((f) => f.imageHash as string);
  let perm = hashes;
  for (let attempt = 0; attempt < 6; attempt++) {
    perm = [...hashes];
    for (let i = perm.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    if (perm.some((h, i) => h !== hashes[i])) break;
  }
  let next = doc;
  frames.forEach((f, i) => {
    next = placeImage(next, f.ref, perm[i]);
  });
  return next;
}

/** Topmost frame under a point in strip units. */
export function hitTestFrame(doc: ProjectDoc, x: number, y: number): FrameInfo | null {
  const frames = allFrames(doc);
  const byLayer = new Map(doc.layers.map((l) => [l.id, l]));
  for (let i = frames.length - 1; i >= 0; i--) {
    const f = frames[i];
    const l = byLayer.get(f.ref.layerId);
    if (!l) continue;
    if (l.type === 'image') {
      const p = toLayerLocal(l, x, y);
      if (p.x >= 0 && p.y >= 0 && p.x <= l.w && p.y <= l.h) return f;
    } else if (containsPoint(f.bounds, x, y)) {
      return f;
    }
  }
  return null;
}

/** Hashes referenced by frames or the background. */
export function usedHashes(doc: ProjectDoc): Set<string> {
  const s = new Set<string>();
  for (const f of allFrames(doc)) if (f.imageHash) s.add(f.imageHash);
  if (doc.background.blurImage) s.add(doc.background.blurImage);
  return s;
}
