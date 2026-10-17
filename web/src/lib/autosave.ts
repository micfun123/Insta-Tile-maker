import { useEffect } from 'react';
import { api, ApiError, NetworkError, type Project } from '../api/client';
import { useEditor } from '../store/editor';
import { drafts } from './idb';

const DEBOUNCE_MS = 1000;

/**
 * Debounced (1 s) autosave with optimistic concurrency, plus an IndexedDB
 * draft as a crash/offline buffer. Status: saved / saving / offline / conflict.
 */
export function useAutosave(projectId: string | null) {
  useEffect(() => {
    if (!projectId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let draftTimer: ReturnType<typeof setTimeout> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let inflight = false;
    let again = false;
    let disposed = false;

    const save = async () => {
      clearTimeout(timer);
      clearTimeout(retryTimer);
      const s = useEditor.getState();
      if (disposed || s.projectId !== projectId || !s.doc || s.saveStatus === 'conflict') return;
      if (s.changeSeq === s.savedSeq) return;
      if (inflight) {
        again = true;
        return;
      }
      inflight = true;
      const seq = s.changeSeq;
      s.setSave('saving');
      try {
        const res = await api.saveProject(projectId, { name: s.name, doc: s.doc, version: s.version });
        const now = useEditor.getState();
        now.markSaved(res.version, seq);
        if (now.changeSeq === seq) {
          now.setSave('saved');
          drafts.delete(projectId);
        } else {
          now.setSave('dirty');
          again = true;
        }
      } catch (e) {
        const st = useEditor.getState();
        if (e instanceof ApiError && e.status === 409) {
          st.setSave('conflict', (e.body as { current: Project }).current);
        } else if (e instanceof NetworkError || !navigator.onLine) {
          st.setSave('offline');
          retryTimer = setTimeout(save, 5000);
        } else {
          st.setSave('error');
          retryTimer = setTimeout(save, 10_000);
        }
      } finally {
        inflight = false;
        if (again && !disposed) {
          again = false;
          timer = setTimeout(save, DEBOUNCE_MS);
        }
      }
    };

    const unsub = useEditor.subscribe((s, prev) => {
      if (s.changeSeq === prev.changeSeq || s.projectId !== projectId || !s.doc) return;
      if (s.saveStatus === 'saved') s.setSave('dirty');
      clearTimeout(timer);
      timer = setTimeout(save, DEBOUNCE_MS);
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => {
        const cur = useEditor.getState();
        if (cur.doc && cur.changeSeq !== cur.savedSeq)
          drafts.put({ projectId, name: cur.name, doc: cur.doc, baseVersion: cur.version, savedAt: Date.now() });
      }, 300);
    });

    const onOnline = () => save();
    const onHide = () => document.visibilityState === 'hidden' && save();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const st = useEditor.getState();
      if (st.changeSeq !== st.savedSeq) {
        save();
        e.preventDefault();
      }
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      disposed = true;
      unsub();
      clearTimeout(timer);
      clearTimeout(draftTimer);
      clearTimeout(retryTimer);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      // Flush pending changes when leaving the editor.
      const s = useEditor.getState();
      if (s.doc && s.changeSeq !== s.savedSeq && s.saveStatus !== 'conflict') {
        api.saveProject(projectId, { name: s.name, doc: s.doc, version: s.version }).then(() => drafts.delete(projectId), () => undefined);
      }
    };
  }, [projectId]);
}

/** Conflict resolution: keep local changes and overwrite the server copy. */
export function overwriteServer() {
  const s = useEditor.getState();
  if (!s.conflict) return;
  useEditor.setState({ version: s.conflict.version, conflict: null, saveStatus: 'dirty', changeSeq: s.changeSeq + 1 });
}

/** Conflict resolution: discard local changes and load the server copy. */
export function reloadFromServer() {
  const s = useEditor.getState();
  if (!s.conflict || !s.projectId) return;
  drafts.delete(s.projectId);
  s.load(s.conflict);
}
