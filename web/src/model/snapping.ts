import { layerBounds, slideAspect } from './geometry';
import type { ProjectDoc, Rect } from './types';

export interface SnapTargets {
  xs: number[];
  ys: number[];
}

/** Slide edges, centres and seams, plus other layers' edges and centres. */
export function snapTargets(doc: ProjectDoc, excludeId: string | null): SnapTargets {
  const a = slideAspect(doc.ratio);
  const xs: number[] = [];
  const ys = [0, 0.5, 1];
  for (let i = 0; i <= doc.slideCount; i++) {
    xs.push(i * a);
    if (i < doc.slideCount) xs.push((i + 0.5) * a);
  }
  for (const l of doc.layers) {
    if (l.id === excludeId) continue;
    const b = layerBounds(l);
    xs.push(b.x, b.x + b.w / 2, b.x + b.w);
    ys.push(b.y, b.y + b.h / 2, b.y + b.h);
  }
  return { xs, ys };
}

export interface SnapResult {
  dx: number;
  dy: number;
  /** Guide line positions that matched (units). */
  vertical: number[];
  horizontal: number[];
}

function best(edges: number[], targets: number[], threshold: number) {
  let delta = 0;
  let dist = threshold;
  for (const e of edges) {
    for (const t of targets) {
      const d = Math.abs(t - e);
      if (d < dist) {
        dist = d;
        delta = t - e;
      }
    }
  }
  return dist < threshold ? delta : null;
}

/** Snaps a moving box's left/centre/right and top/middle/bottom to targets. */
export function snapBox(box: Rect, targets: SnapTargets, threshold: number): SnapResult {
  const ex = [box.x, box.x + box.w / 2, box.x + box.w];
  const ey = [box.y, box.y + box.h / 2, box.y + box.h];
  const dx = best(ex, targets.xs, threshold);
  const dy = best(ey, targets.ys, threshold);
  const near = (v: number, list: number[]) => list.some((e) => Math.abs(e - v) < 1e-6);
  return {
    dx: dx ?? 0,
    dy: dy ?? 0,
    vertical: dx === null ? [] : targets.xs.filter((t) => near(t, ex.map((e) => e + dx))),
    horizontal: dy === null ? [] : targets.ys.filter((t) => near(t, ey.map((e) => e + dy))),
  };
}

/** Snaps a single value (used for resize anchors). */
export function snapValue(v: number, targets: number[], threshold: number): number | null {
  return best([v], targets, threshold) === null ? null : v + (best([v], targets, threshold) as number);
}
