import { newId } from './ids';
import type { LayoutNode } from './types';
import { DEFAULT_CROP } from './types';
import type { LayoutPreset } from './ops';

const F = (): LayoutNode => ({ kind: 'frame', id: newId('f'), imageHash: null, crop: { ...DEFAULT_CROP } });
const split = (dir: 'row' | 'col', ratios: number[], children: LayoutNode[]): LayoutNode => ({
  kind: 'split',
  id: newId('s'),
  dir,
  ratios,
  children,
});
const R = (ratios: number[], ...c: LayoutNode[]) => split('row', ratios, c);
const C = (ratios: number[], ...c: LayoutNode[]) => split('col', ratios, c);
const even = (n: number) => Array.from({ length: n }, () => 1 / n);
const Rn = (n: number) => R(even(n), ...Array.from({ length: n }, F));
const Cn = (n: number) => C(even(n), ...Array.from({ length: n }, F));
const grid = (rows: number, cols: number) => C(even(rows), ...Array.from({ length: rows }, () => Rn(cols)));

type P = Omit<LayoutPreset, 'gutter' | 'margin'> & { gutter?: number; margin?: number };
const p = (x: P): LayoutPreset => ({ gutter: 12, margin: 0, ...x });

export const LAYOUT_PRESETS: LayoutPreset[] = [
  // 1-slide grids
  p({ key: 'full', name: 'Full bleed', group: '1-slide', span: 1, gutter: 0, build: F }),
  p({ key: 'framed', name: 'Framed', group: '1-slide', span: 1, margin: 72, build: F }),
  p({ key: '2col', name: '2 columns', group: '1-slide', span: 1, build: () => Rn(2) }),
  p({ key: '2row', name: '2 rows', group: '1-slide', span: 1, build: () => Cn(2) }),
  p({ key: '3col', name: '3 columns', group: '1-slide', span: 1, build: () => Rn(3) }),
  p({ key: '3row', name: '3 rows', group: '1-slide', span: 1, build: () => Cn(3) }),
  p({ key: '2x2', name: '2 × 2', group: '1-slide', span: 1, build: () => grid(2, 2) }),
  p({ key: '3x3', name: '3 × 3', group: '1-slide', span: 1, gutter: 8, build: () => grid(3, 3) }),
  p({ key: '3x2', name: '3 × 2', group: '1-slide', span: 1, build: () => grid(3, 2) }),
  p({ key: 'big-left', name: 'Big left + 2', group: '1-slide', span: 1, build: () => R([0.6, 0.4], F(), Cn(2)) }),
  p({ key: 'big-top', name: 'Big top + 2', group: '1-slide', span: 1, build: () => C([0.6, 0.4], F(), Rn(2)) }),
  p({ key: 'big-top-3', name: 'Big top + 3', group: '1-slide', span: 1, build: () => C([0.65, 0.35], F(), Rn(3)) }),

  // 2-slide spans
  p({ key: 'pano2', name: '2-slide panorama', group: '2-slide', span: 2, gutter: 0, build: F }),
  p({ key: 'pano2-framed', name: 'Framed panorama', group: '2-slide', span: 2, margin: 60, build: F }),
  p({ key: '3col-2', name: '3 across 2', group: '2-slide', span: 2, build: () => Rn(3) }),
  p({ key: '4col-2', name: '4 across 2', group: '2-slide', span: 2, build: () => Rn(4) }),
  p({ key: 'seam-hero', name: 'Seam hero', group: '2-slide', span: 2, build: () => R([0.25, 0.5, 0.25], Cn(2), F(), Cn(2)) }),
  p({ key: 'pano-top-4', name: 'Pano top + 4', group: '2-slide', span: 2, build: () => C([0.6, 0.4], F(), Rn(4)) }),
  p({ key: 'offset-2', name: 'Offset', group: '2-slide', span: 2, build: () => R([0.35, 0.65], F(), Cn(2)) }),
  p({ key: 'grid-2x4', name: '2 × 4 grid', group: '2-slide', span: 2, build: () => grid(2, 4) }),

  // 3-slide panoramas
  p({ key: 'pano3', name: '3-slide panorama', group: '3-slide', span: 3, gutter: 0, build: F }),
  p({ key: 'pano3-framed', name: 'Framed panorama', group: '3-slide', span: 3, margin: 60, build: F }),
  p({ key: '5col-3', name: '5 across 3', group: '3-slide', span: 3, build: () => Rn(5) }),
  p({ key: 'center-hero-3', name: 'Centre hero', group: '3-slide', span: 3, build: () => R([0.3, 0.4, 0.3], Cn(2), F(), Cn(2)) }),
  p({ key: 'pano-top-6', name: 'Pano top + 6', group: '3-slide', span: 3, build: () => C([0.55, 0.45], F(), Rn(6)) }),
  p({ key: 'wave-3', name: 'Wave', group: '3-slide', span: 3, build: () => R([0.2, 0.3, 0.2, 0.3], F(), Cn(2), F(), Cn(2)) }),

  // Mixed
  p({ key: 'mosaic-2', name: 'Mosaic', group: 'mixed', span: 2, build: () => R([0.3, 0.4, 0.3], F(), Cn(2), F()) }),
  p({ key: 'stairs-2', name: 'Staircase', group: 'mixed', span: 2, build: () => R([0.5, 0.5], C([0.3, 0.7], F(), F()), C([0.7, 0.3], F(), F())) }),
  p({ key: 'pano-grid-3', name: 'Pano + grid', group: 'mixed', span: 3, build: () => R([2 / 3, 1 / 3], F(), grid(2, 2)) }),
  p({ key: 'hero-4-3', name: 'Hero + 4', group: 'mixed', span: 3, build: () => R([0.4, 0.6], F(), C([0.5, 0.5], Rn(2), Rn(2))) }),
  p({ key: 'film-3', name: 'Film strip', group: 'mixed', span: 3, margin: 90, build: () => Rn(6) }),
];

export const PRESET_GROUPS: { key: LayoutPreset['group']; label: string }[] = [
  { key: '1-slide', label: '1-slide grids' },
  { key: '2-slide', label: '2-slide spans' },
  { key: '3-slide', label: '3-slide panoramas' },
  { key: 'mixed', label: 'Mixed' },
];
