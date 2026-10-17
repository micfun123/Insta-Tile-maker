import type { FrameNode, LayoutLayer, LayoutNode, Rect, SplitNode } from './types';

/** Minimum frame size along either axis, in units (5% of slide height). */
export const MIN_FRAME = 0.05;

export interface LaidOutFrame {
  node: FrameNode;
  rect: Rect;
}

export interface Divider {
  splitId: string;
  /** Divider between children[index] and children[index + 1]. */
  index: number;
  dir: 'row' | 'col';
  /** Gutter band in strip units (zero-width when gutter = 0). */
  rect: Rect;
  /** Space shared by the split's children along its axis (excluding gutters). */
  available: number;
}

export interface LayoutResult {
  frames: LaidOutFrame[];
  dividers: Divider[];
  inner: Rect;
}

/** Lays out a split tree inside a layout layer. `unitPx` converts px settings (gutter, margin) to units. */
export function computeLayout(layer: Pick<LayoutLayer, 'x' | 'y' | 'w' | 'h' | 'gutter' | 'margin' | 'root'>, unitPx: number): LayoutResult {
  const g = Math.max(0, layer.gutter) / unitPx;
  const m = Math.max(0, layer.margin) / unitPx;
  const inner: Rect = {
    x: layer.x + m,
    y: layer.y + m,
    w: Math.max(0, layer.w - 2 * m),
    h: Math.max(0, layer.h - 2 * m),
  };
  const frames: LaidOutFrame[] = [];
  const dividers: Divider[] = [];
  const walk = (node: LayoutNode, r: Rect) => {
    if (node.kind === 'frame') {
      frames.push({ node, rect: r });
      return;
    }
    const n = node.children.length;
    const horizontal = node.dir === 'row';
    const size = horizontal ? r.w : r.h;
    const available = Math.max(0, size - g * (n - 1));
    const ratios = normalizeRatios(node.ratios, n);
    let pos = horizontal ? r.x : r.y;
    node.children.forEach((child, i) => {
      const len = available * ratios[i];
      const cr: Rect = horizontal ? { x: pos, y: r.y, w: len, h: r.h } : { x: r.x, y: pos, w: r.w, h: len };
      walk(child, cr);
      pos += len;
      if (i < n - 1) {
        dividers.push({
          splitId: node.id,
          index: i,
          dir: node.dir,
          rect: horizontal ? { x: pos, y: r.y, w: g, h: r.h } : { x: r.x, y: pos, w: r.w, h: g },
          available,
        });
        pos += g;
      }
    });
  };
  walk(layer.root, inner);
  return { frames, dividers, inner };
}

export function normalizeRatios(ratios: number[], n: number): number[] {
  const r = Array.from({ length: n }, (_, i) => (ratios[i] > 0 ? ratios[i] : 1 / n));
  const sum = r.reduce((a, b) => a + b, 0);
  return r.map((v) => v / sum);
}

/** Smallest size a subtree can take along an axis without any frame dropping below MIN_FRAME. */
export function minSize(node: LayoutNode, axis: 'x' | 'y', gutter: number): number {
  if (node.kind === 'frame') return MIN_FRAME;
  const along = (node.dir === 'row') === (axis === 'x');
  const mins = node.children.map((c) => minSize(c, axis, gutter));
  return along ? mins.reduce((a, b) => a + b, 0) + gutter * (node.children.length - 1) : Math.max(...mins);
}

export function findNode(root: LayoutNode, id: string): LayoutNode | null {
  if (root.id === id) return root;
  if (root.kind === 'split') {
    for (const c of root.children) {
      const hit = findNode(c, id);
      if (hit) return hit;
    }
  }
  return null;
}

/** Returns a copy of the tree with node `id` replaced by fn(node). */
export function mapNode(root: LayoutNode, id: string, fn: (n: LayoutNode) => LayoutNode): LayoutNode {
  if (root.id === id) return fn(root);
  if (root.kind === 'split') {
    let changed = false;
    const children = root.children.map((c) => {
      const next = mapNode(c, id, fn);
      if (next !== c) changed = true;
      return next;
    });
    return changed ? { ...root, children } : root;
  }
  return root;
}

export function frameNodes(root: LayoutNode): FrameNode[] {
  if (root.kind === 'frame') return [root];
  return root.children.flatMap(frameNodes);
}

/** Maps every frame in the tree (used for bulk image edits). */
export function mapFrames(root: LayoutNode, fn: (f: FrameNode) => FrameNode): LayoutNode {
  if (root.kind === 'frame') return fn(root);
  return { ...root, children: root.children.map((c) => mapFrames(c, fn)) };
}

/**
 * Moves the divider between two neighbouring children by `delta` units,
 * resizing both and keeping every frame ≥ MIN_FRAME. `gutter` is in units.
 */
export function resizeDivider(
  root: LayoutNode,
  splitId: string,
  index: number,
  delta: number,
  available: number,
  gutter: number,
): LayoutNode {
  return mapNode(root, splitId, (node) => {
    if (node.kind !== 'split' || index < 0 || index >= node.children.length - 1 || available <= 0) return node;
    const axis = node.dir === 'row' ? 'x' : 'y';
    const ratios = normalizeRatios(node.ratios, node.children.length);
    const a = ratios[index] * available;
    const b = ratios[index + 1] * available;
    const minA = minSize(node.children[index], axis, gutter);
    const minB = minSize(node.children[index + 1], axis, gutter);
    if (a + b < minA + minB) return node;
    const newA = Math.min(a + b - minB, Math.max(minA, a + delta));
    const next = [...ratios];
    next[index] = newA / available;
    next[index + 1] = (a + b - newA) / available;
    return { ...node, ratios: next } as SplitNode;
  });
}

/** Splits a frame into two side-by-side (row) or stacked (col) frames. */
export function splitFrame(root: LayoutNode, frameId: string, dir: 'row' | 'col', newId: () => string): LayoutNode {
  return mapNode(root, frameId, (n) => {
    if (n.kind !== 'frame') return n;
    return {
      kind: 'split',
      id: newId(),
      dir,
      ratios: [0.5, 0.5],
      children: [n, { kind: 'frame', id: newId(), imageHash: null, crop: { scale: 1, offsetX: 0, offsetY: 0 } }],
    };
  });
}

/** Removes a frame; its siblings absorb the space. Returns null if it was the only frame. */
export function removeFrame(root: LayoutNode, frameId: string): LayoutNode | null {
  if (root.kind === 'frame') return root.id === frameId ? null : root;
  const idx = root.children.findIndex((c) => c.id === frameId);
  if (idx >= 0) {
    const children = root.children.filter((_, i) => i !== idx);
    const ratios = root.ratios.filter((_, i) => i !== idx);
    if (children.length === 1) return children[0];
    return { ...root, children, ratios: normalizeRatios(ratios, children.length) };
  }
  let changed = false;
  const children = root.children.map((c) => {
    const next = removeFrame(c, frameId);
    if (next !== c) changed = true;
    return next as LayoutNode;
  });
  return changed ? { ...root, children } : root;
}
