import { describe, expect, it } from 'vitest';
import { computeLayout, MIN_FRAME, minSize, resizeDivider } from './layoutTree';
import type { LayoutNode, SplitNode } from './types';

const f = (id: string): LayoutNode => ({ kind: 'frame', id, imageHash: null, crop: { scale: 1, offsetX: 0, offsetY: 0 } });
const row = (id: string, ratios: number[], ...children: LayoutNode[]): SplitNode => ({ kind: 'split', id, dir: 'row', ratios, children });
const col = (id: string, ratios: number[], ...children: LayoutNode[]): SplitNode => ({ kind: 'split', id, dir: 'col', ratios, children });

describe('computeLayout', () => {
  it('lays out frames with gutters and margins in units', () => {
    const root = row('r', [0.5, 0.5], f('a'), col('c', [0.5, 0.5], f('b'), f('c2')));
    const res = computeLayout({ x: 0, y: 0, w: 1.6, h: 1, gutter: 100, margin: 50, root }, 1000);
    const [a, b, c] = res.frames;
    expect(res.inner).toEqual({ x: 0.05, y: 0.05, w: 1.5, h: 0.9 });
    expect(a.rect.x).toBeCloseTo(0.05);
    expect(a.rect.w).toBeCloseTo(0.7); // (1.5 - 0.1) / 2
    expect(b.rect.x).toBeCloseTo(0.85);
    expect(b.rect.h).toBeCloseTo(0.4);
    expect(c.rect.y).toBeCloseTo(0.55);
    expect(res.dividers).toHaveLength(2);
    expect(res.dividers[1].dir).toBe('col');
    expect(res.dividers[0].rect.x).toBeCloseTo(0.75);
    expect(res.dividers[0].rect.w).toBeCloseTo(0.1);
  });
});

describe('resizeDivider', () => {
  it('resizes both neighbouring frames', () => {
    const root = row('r', [0.5, 0.5], f('a'), f('b'));
    const next = resizeDivider(root, 'r', 0, 0.2, 2, 0) as SplitNode;
    expect(next.ratios[0]).toBeCloseTo(0.6);
    expect(next.ratios[1]).toBeCloseTo(0.4);
    expect(next.ratios[0] + next.ratios[1]).toBeCloseTo(1);
    expect(root.ratios).toEqual([0.5, 0.5]); // immutable
  });

  it('enforces the 5% minimum frame size', () => {
    const root = row('r', [0.5, 0.5], f('a'), f('b'));
    const next = resizeDivider(root, 'r', 0, 5, 1, 0) as SplitNode;
    expect(next.ratios[1] * 1).toBeCloseTo(MIN_FRAME);
    const back = resizeDivider(root, 'r', 0, -5, 1, 0) as SplitNode;
    expect(back.ratios[0]).toBeCloseTo(MIN_FRAME);
  });

  it('respects nested subtrees along the same axis', () => {
    // Right child is a row of 3 frames with gutters: its minimum is 3·5% + 2 gutters.
    const inner = row('inner', [1 / 3, 1 / 3, 1 / 3], f('x'), f('y'), f('z'));
    const root = row('r', [0.5, 0.5], f('a'), inner);
    const g = 0.02;
    expect(minSize(inner, 'x', g)).toBeCloseTo(0.19);
    expect(minSize(inner, 'y', g)).toBeCloseTo(MIN_FRAME);
    const next = resizeDivider(root, 'r', 0, 10, 1, g) as SplitNode;
    expect(next.ratios[1]).toBeCloseTo(0.19);
  });

  it('only touches the targeted split', () => {
    const root = col('c', [0.5, 0.5], row('r1', [0.5, 0.5], f('a'), f('b')), row('r2', [0.5, 0.5], f('c'), f('d')));
    const next = resizeDivider(root, 'r2', 0, 0.1, 1, 0) as SplitNode;
    expect((next.children[0] as SplitNode).ratios).toEqual([0.5, 0.5]);
    expect((next.children[1] as SplitNode).ratios[0]).toBeCloseTo(0.6);
    expect(next.children[0]).toBe(root.children[0]);
  });
});
