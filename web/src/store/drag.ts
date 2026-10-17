import { create } from 'zustand';
import type { FrameRef } from '../model/types';

/** Cross-component drag state: tray → canvas drops and frame → frame swaps. */
interface DragState {
  /** Frame currently under a dragged photo. */
  dropTarget: FrameRef | null;
  setDropTarget: (r: FrameRef | null) => void;
}

export const useDrag = create<DragState>((set, get) => ({
  dropTarget: null,
  setDropTarget: (r) => {
    const cur = get().dropTarget;
    if (cur?.layerId === r?.layerId && cur?.nodeId === r?.nodeId) return;
    set({ dropTarget: r });
  },
}));

/** Imperative hooks the canvas registers so DOM overlays can map points. */
export const canvasBridge: {
  clientToUnits: (clientX: number, clientY: number) => { x: number; y: number } | null;
  scrollToSlide: (i: number) => void;
} = {
  clientToUnits: () => null,
  scrollToSlide: () => undefined,
};
