import { create } from 'zustand';
import type { Project } from '../api/client';
import type { FrameRef, ProjectDoc } from '../model/types';

export const HISTORY_LIMIT = 50;

export type SaveStatus = 'saved' | 'dirty' | 'saving' | 'offline' | 'conflict' | 'error';

export interface Overlays {
  dividers: boolean;
  safeZones: boolean;
  profileGrid: boolean;
}

interface EditorState {
  projectId: string | null;
  name: string;
  /** Server version the current doc is based on. */
  version: number;
  doc: ProjectDoc | null;
  past: ProjectDoc[];
  future: ProjectDoc[];
  gestureBase: ProjectDoc | null;
  /** Increments on every local change; autosave compares it. */
  changeSeq: number;
  /** changeSeq of the last state known to be on the server. */
  savedSeq: number;

  selectedId: string | null;
  selectedFrame: FrameRef | null;
  cropTarget: FrameRef | null;
  /** refKeys of frames to highlight (upscale warnings). */
  highlight: string[];
  overlays: Overlays;
  /** Index of the slide nearest the viewport centre (for inserts). */
  focusSlide: number;

  saveStatus: SaveStatus;
  conflict: Project | null;

  load: (p: Project) => void;
  reset: () => void;
  commit: (fn: (d: ProjectDoc) => ProjectDoc) => void;
  /** Updates the doc without a history entry (use inside a gesture). */
  live: (fn: (d: ProjectDoc) => ProjectDoc) => void;
  beginGesture: () => void;
  endGesture: () => void;
  undo: () => void;
  redo: () => void;
  rename: (name: string) => void;
  select: (id: string | null, frame?: FrameRef | null) => void;
  setCrop: (ref: FrameRef | null) => void;
  setHighlight: (keys: string[]) => void;
  toggleOverlay: (k: keyof Overlays) => void;
  setFocusSlide: (i: number) => void;
  setSave: (s: SaveStatus, conflict?: Project | null) => void;
  markSaved: (version: number, seq: number) => void;
}

export const useEditor = create<EditorState>((set, get) => ({
  projectId: null,
  name: '',
  version: 0,
  doc: null,
  past: [],
  future: [],
  gestureBase: null,
  changeSeq: 0,
  savedSeq: 0,
  selectedId: null,
  selectedFrame: null,
  cropTarget: null,
  highlight: [],
  overlays: { dividers: true, safeZones: false, profileGrid: false },
  focusSlide: 0,
  saveStatus: 'saved',
  conflict: null,

  load: (p) =>
    set({
      projectId: p.id,
      name: p.name,
      version: p.version,
      doc: p.doc,
      past: [],
      future: [],
      gestureBase: null,
      selectedId: null,
      selectedFrame: null,
      cropTarget: null,
      highlight: [],
      saveStatus: 'saved',
      conflict: null,
      savedSeq: get().changeSeq,
    }),
  reset: () => set({ projectId: null, doc: null, past: [], future: [] }),

  commit: (fn) => {
    const { doc, past, changeSeq } = get();
    if (!doc) return;
    const next = fn(doc);
    if (next === doc) return;
    set({ doc: next, past: [...past, doc].slice(-HISTORY_LIMIT), future: [], changeSeq: changeSeq + 1 });
  },
  live: (fn) => {
    const { doc, changeSeq } = get();
    if (!doc) return;
    const next = fn(doc);
    if (next !== doc) set({ doc: next, changeSeq: changeSeq + 1 });
  },
  beginGesture: () => set({ gestureBase: get().doc }),
  endGesture: () => {
    const { gestureBase, doc, past } = get();
    if (gestureBase && doc && gestureBase !== doc) {
      set({ past: [...past, gestureBase].slice(-HISTORY_LIMIT), future: [], gestureBase: null });
    } else set({ gestureBase: null });
  },
  undo: () => {
    const { past, future, doc, changeSeq } = get();
    if (!past.length || !doc) return;
    // The photo tray is not part of undo history: keep the current one.
    set({ doc: { ...past[past.length - 1], tray: doc.tray }, past: past.slice(0, -1), future: [doc, ...future], changeSeq: changeSeq + 1, cropTarget: null });
  },
  redo: () => {
    const { past, future, doc, changeSeq } = get();
    if (!future.length || !doc) return;
    set({ doc: { ...future[0], tray: doc.tray }, future: future.slice(1), past: [...past, doc].slice(-HISTORY_LIMIT), changeSeq: changeSeq + 1, cropTarget: null });
  },
  rename: (name) => set({ name, changeSeq: get().changeSeq + 1 }),
  select: (id, frame = null) => {
    const { cropTarget } = get();
    set({ selectedId: id, selectedFrame: frame, cropTarget: cropTarget && cropTarget.layerId === id ? cropTarget : null });
  },
  setCrop: (ref) => set({ cropTarget: ref, ...(ref ? { selectedId: ref.layerId, selectedFrame: ref } : {}) }),
  setHighlight: (keys) => set({ highlight: keys }),
  toggleOverlay: (k) => set({ overlays: { ...get().overlays, [k]: !get().overlays[k] } }),
  setFocusSlide: (i) => get().focusSlide !== i && set({ focusSlide: i }),
  setSave: (s, conflict = null) => set({ saveStatus: s, conflict }),
  markSaved: (version, seq) => set({ version, savedSeq: seq }),
}));

/** Applies a server document after a conflict reload (resets history). */
export function replaceFromServer(p: Project) {
  useEditor.getState().load(p);
}
