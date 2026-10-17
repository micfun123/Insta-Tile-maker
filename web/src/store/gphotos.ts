import { create } from 'zustand';
import { api, ApiError, photosConsentUrl, type ImageInfo } from '../api/client';
import { useImages, useSession } from './session';

export type ImportPhase = 'idle' | 'starting' | 'picking' | 'importing' | 'done' | 'reconnect' | 'error';

interface Failure {
  filename: string;
  reason: string;
}

interface ImportState {
  open: boolean;
  phase: ImportPhase;
  sessionId: string | null;
  pickerUri: string | null;
  popupBlocked: boolean;
  counts: { total: number; imported: number; failed: number; skipped: number };
  failures: Failure[];
  skipped: Failure[];
  error: string | null;
  show: () => void;
  close: () => void;
  start: (onImported: (hashes: string[]) => void) => Promise<void>;
  cancel: () => Promise<void>;
  /** Picks up a picker session that was running before a reload. */
  resume: (onImported: (hashes: string[]) => void) => void;
}

const SESSION_KEY = 'cs:gphotos-session';
let es: EventSource | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let popup: Window | null = null;

function stopTimers() {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = null;
  es?.close();
  es = null;
}

const initialCounts = { total: 0, imported: 0, failed: 0, skipped: 0 };

export const useGPhotos = create<ImportState>((set, get) => {
  const fail = (e: unknown) => {
    stopTimers();
    sessionStorage.removeItem(SESSION_KEY);
    if (e instanceof ApiError && (e.code === 'gphotos_reconnect' || e.code === 'gphotos_not_connected')) {
      useSession.getState().setGPhotos(e.code === 'gphotos_reconnect' ? 'expired' : 'none');
      set({ phase: 'reconnect', error: e.message });
      return;
    }
    set({ phase: 'error', error: e instanceof Error ? e.message : String(e) });
  };

  const listen = (id: string, onImported: (h: string[]) => void) => {
    es?.close();
    es = new EventSource(`/api/gphotos/sessions/${encodeURIComponent(id)}/events`);
    const data = (ev: MessageEvent) => JSON.parse(ev.data) as { counts?: ImportState['counts']; image?: ImageInfo; filename?: string; reason?: string };
    const counts = (d: { counts?: ImportState['counts'] }) => d.counts && set({ counts: d.counts });
    es.addEventListener('progress', (ev) => counts(data(ev as MessageEvent)));
    es.addEventListener('item', (ev) => {
      const d = data(ev as MessageEvent);
      counts(d);
      if (d.image) {
        useImages.getState().add(d.image);
        onImported([d.image.hash]);
      }
    });
    es.addEventListener('item_failed', (ev) => {
      const d = data(ev as MessageEvent);
      counts(d);
      set({ failures: [...get().failures, { filename: d.filename ?? '?', reason: d.reason ?? 'unknown error' }] });
    });
    es.addEventListener('skipped', (ev) => {
      const d = data(ev as MessageEvent);
      counts(d);
      set({ skipped: [...get().skipped, { filename: d.filename ?? '?', reason: d.reason ?? '' }] });
    });
    es.addEventListener('done', (ev) => {
      counts(data(ev as MessageEvent));
      stopTimers();
      sessionStorage.removeItem(SESSION_KEY);
      set({ phase: 'done' });
      useSession.getState().refresh();
    });
    es.addEventListener('error', (ev) => {
      // Server-sent "error" events carry data; connection errors don't.
      const me = ev as MessageEvent;
      if (!me.data) return; // EventSource retries on its own
      const d = data(me);
      stopTimers();
      sessionStorage.removeItem(SESSION_KEY);
      if (d.reason === 'gphotos_reconnect') {
        useSession.getState().setGPhotos('expired');
        set({ phase: 'reconnect', error: 'Google Photos access expired.' });
      } else set({ phase: 'error', error: d.reason ?? 'Import failed' });
    });
  };

  const poll = (id: string, interval: number, onImported: (h: string[]) => void) => {
    pollTimer = setTimeout(async () => {
      try {
        const st = await api.pollPicker(id);
        if (get().sessionId !== id) return;
        if (st.state === 'picking') {
          poll(id, Math.max(1000, st.pollIntervalMs), onImported);
          return;
        }
        if (st.state === 'expired') {
          fail(new Error('The Google Photos picker timed out. Start a new import.'));
          return;
        }
        popup?.close();
        set({ phase: 'importing' });
        listen(id, onImported);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) fail(new Error('Import session not found (the server may have restarted).'));
        else if (e instanceof ApiError) fail(e);
        else poll(id, Math.min(30_000, Math.max(1000, interval * 2)), onImported); // network hiccup: back off
      }
    }, interval);
  };

  return {
    open: false,
    phase: 'idle',
    sessionId: null,
    pickerUri: null,
    popupBlocked: false,
    counts: initialCounts,
    failures: [],
    skipped: [],
    error: null,
    show: () => set({ open: true }),
    close: () => {
      if (get().phase === 'picking' || get().phase === 'importing') {
        set({ open: false }); // keep running in the background
        return;
      }
      stopTimers();
      set({ open: false, phase: 'idle', counts: initialCounts, failures: [], skipped: [], error: null });
    },

    /** Must be called from a click handler (opens the picker window). */
    start: async (onImported) => {
      const status = useSession.getState().me?.gphotos;
      if (status !== 'active') {
        // Incremental consent: request the Photos Picker scope only now.
        location.href = photosConsentUrl(location.pathname + '?gphotos=resume');
        return;
      }
      stopTimers();
      // Open synchronously so popup blockers allow it; navigate once we have the URL.
      popup = window.open('about:blank', '_blank');
      if (popup) popup.opener = null;
      set({ open: true, phase: 'starting', counts: initialCounts, failures: [], skipped: [], error: null, popupBlocked: false });
      try {
        const s = await api.createPicker();
        sessionStorage.setItem(SESSION_KEY, s.sessionId);
        const uri = s.pickerUri.replace(/\/$/, '') + '/autoclose';
        set({ sessionId: s.sessionId, pickerUri: uri, phase: 'picking' });
        if (popup && !popup.closed) popup.location.href = uri;
        else set({ popupBlocked: true });
        poll(s.sessionId, Math.max(1000, s.pollIntervalMs), onImported);
      } catch (e) {
        popup?.close();
        fail(e);
      }
    },

    resume: (onImported) => {
      const id = sessionStorage.getItem(SESSION_KEY);
      if (!id || get().sessionId) return;
      set({ open: true, phase: 'picking', sessionId: id, counts: initialCounts, failures: [], skipped: [], error: null });
      poll(id, 0, onImported);
    },

    cancel: async () => {
      const id = get().sessionId;
      stopTimers();
      popup?.close();
      sessionStorage.removeItem(SESSION_KEY);
      set({ phase: 'idle', open: false, sessionId: null });
      if (id) await api.cancelPicker(id).catch(() => undefined);
    },
  };
});

