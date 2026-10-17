import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import { StripCanvas } from '../components/StripCanvas';
import { PhotoTray, addHashesToTray } from '../components/PhotoTray';
import { SlideStrip } from '../components/SlideStrip';
import { Inspector } from '../components/Inspector';
import { LayoutPicker } from '../components/LayoutPicker';
import { ExportDialog } from '../components/ExportDialog';
import { PreviewMode } from '../components/PreviewMode';
import { ImportDialog } from '../components/ImportDialog';
import { Button, Icon, IconButton, Modal, Spinner } from '../components/ui';
import { overwriteServer, reloadFromServer, useAutosave } from '../lib/autosave';
import { drafts, type Draft } from '../lib/idb';
import { stripThumbnail } from '../lib/export';
import { isMac, isTouchDevice } from '../lib/device';
import { linkProps, navigate } from '../lib/router';
import { getFrame, placeImage } from '../model/frames';
import { slideAspect, unitPx } from '../model/geometry';
import { newId } from '../model/ids';
import { migrateDoc } from '../model/migrate';
import { deleteLayer, duplicateLayer, shiftZ, updateLayer } from '../model/ops';
import { stripToTemplate } from '../model/template';
import type { Layer } from '../model/types';
import { DEFAULT_CROP } from '../model/types';
import { useEditor, type SaveStatus } from '../store/editor';
import { useGPhotos } from '../store/gphotos';
import { metaMap, useImages, useSession } from '../store/session';
import { toast, useToasts } from '../store/toast';

const statusText: Record<SaveStatus, string> = {
  saved: 'Saved',
  dirty: 'Unsaved',
  saving: 'Saving…',
  offline: 'Offline — will retry',
  conflict: 'Conflict',
  error: 'Save failed — retrying',
};

function SaveIndicator() {
  const s = useEditor((x) => x.saveStatus);
  const color = s === 'saved' ? 'bg-emerald-400' : s === 'saving' || s === 'dirty' ? 'bg-amber-300' : 'bg-red-400';
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs text-ink-300" data-testid="save-status" aria-live="polite">
      <span className={`h-2 w-2 rounded-full ${color}`} />
      {statusText[s]}
    </span>
  );
}

function ConflictBanner() {
  const conflict = useEditor((s) => s.conflict);
  if (!conflict) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 bg-amber-900/80 px-4 py-2 text-sm">
      <Icon name="warn" />
      <span className="flex-1">Changed elsewhere — this project was saved from another tab or device.</span>
      <Button onClick={reloadFromServer}>Reload theirs</Button>
      <Button variant="primary" onClick={overwriteServer}>
        Overwrite with mine
      </Button>
    </div>
  );
}

function addLayer(kind: 'image' | 'text' | 'rect') {
  const st = useEditor.getState();
  const doc = st.doc;
  if (!doc) return;
  const a = slideAspect(doc.ratio);
  const x0 = st.focusSlide * a;
  const id = newId('L');
  let layer: Layer;
  if (kind === 'image') layer = { id, type: 'image', x: x0 + a * 0.2, y: 0.2, w: a * 0.6, h: 0.6, rotation: 0, cornerRadius: 0, imageHash: null, crop: { ...DEFAULT_CROP } };
  else if (kind === 'rect') layer = { id, type: 'rect', x: x0 + a * 0.1, y: 0.4, w: a * 0.8, h: 0.2, rotation: 0, fill: '#ff6b4a', cornerRadius: 0 };
  else
    layer = {
      id,
      type: 'text',
      x: x0 + a * 0.1,
      y: 0.42,
      w: a * 0.8,
      h: 0.08,
      rotation: 0,
      text: 'Your text',
      fontFamily: 'Inter, system-ui, sans-serif',
      fontSize: 0.06,
      fontStyle: 'bold',
      color: doc.background.color.toLowerCase() === '#ffffff' ? '#111111' : '#ffffff',
      align: 'center',
      lineHeight: 1.15,
    };
  st.commit((d) => ({ ...d, layers: [...d.layers, layer] }));
  st.select(id);
}

/** Global editor shortcuts. */
function useShortcuts(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"]')) return;
      const st = useEditor.getState();
      if (!st.doc) return;
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) st.redo();
        else st.undo();
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        st.redo();
        return;
      }
      if (e.key === 'Escape') {
        if (st.cropTarget) st.setCrop(null);
        else st.select(null);
        return;
      }
      const id = st.selectedId;
      if (!id) return;
      if (mod && key === 'd') {
        e.preventDefault();
        let nid: string | null = null;
        st.commit((d) => {
          const r = duplicateLayer(d, id);
          nid = r.newId;
          return r.doc;
        });
        if (nid) st.select(nid);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const f = st.selectedFrame;
        const frame = f ? getFrame(st.doc, f) : null;
        if (f && f.nodeId && frame?.imageHash) st.commit((d) => placeImage(d, f, null));
        else {
          st.commit((d) => deleteLayer(d, id));
          st.select(null);
        }
        return;
      }
      if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        st.commit((d) => shiftZ(d, id, e.key === ']' ? 1 : -1));
        return;
      }
      const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
      if (arrows[e.key]) {
        e.preventDefault();
        const step = (e.shiftKey ? 10 : 1) / unitPx(st.doc.ratio); // export pixels
        const [dx, dy] = arrows[e.key];
        const l = st.doc.layers.find((x) => x.id === id);
        if (!l) return;
        // Coalesce key-repeat nudges into one undo step.
        if (!e.repeat) st.commit((d) => updateLayer(d, id, { x: l.x + dx * step, y: l.y + dy * step }));
        else st.live((d) => updateLayer(d, id, { x: l.x + dx * step, y: l.y + dy * step }));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}

function SaveTemplateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const projectName = useEditor((s) => s.name);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setName(`${projectName} template`);
  }, [open, projectName]);
  const save = async () => {
    const st = useEditor.getState();
    if (!st.doc) return;
    setBusy(true);
    try {
      const tpl = stripToTemplate(st.doc);
      const thumb = await stripThumbnail(tpl, metaMap(useImages.getState().byHash));
      await api.createTemplate(name, tpl, thumb);
      toast.success('Template saved');
      onClose();
    } catch (e) {
      toast.error('Could not save template: ' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Save as template">
      <p className="mb-3 text-sm text-ink-300">Saves the layout only — slides, ratio, background, layouts, gutters and text/shape layers. Photos become empty placeholders.</p>
      <input className="mb-4 h-10 w-full rounded-lg bg-ink-700 px-3 text-sm outline-none focus:ring-2 focus:ring-coral-500" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || !name.trim()} onClick={save}>
          {busy && <Spinner className="h-4 w-4" />} Save template
        </Button>
      </div>
    </Modal>
  );
}

function DraftPrompt({ draft, onDone }: { draft: Draft; onDone: () => void }) {
  return (
    <Modal open onClose={onDone} title="Restore unsaved changes?">
      <p className="mb-4 text-sm text-ink-300">
        This device has changes from {new Date(draft.savedAt).toLocaleString()} that never reached the server (the app closed or went offline).
      </p>
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            drafts.delete(draft.projectId);
            onDone();
          }}
        >
          Discard
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            const st = useEditor.getState();
            st.commit(() => migrateDoc(draft.doc));
            if (draft.name !== st.name) st.rename(draft.name);
            onDone();
          }}
        >
          Restore
        </Button>
      </div>
    </Modal>
  );
}

export function EditorPage({ projectId }: { projectId: string }) {
  const doc = useEditor((s) => s.doc);
  const loadedId = useEditor((s) => s.projectId);
  const name = useEditor((s) => s.name);
  const canUndo = useEditor((s) => s.past.length > 0);
  const canRedo = useEditor((s) => s.future.length > 0);
  const cropTarget = useEditor((s) => s.cropTarget);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [picker, setPicker] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [preview, setPreview] = useState(false);
  const [saveTpl, setSaveTpl] = useState(false);
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState(!isTouchDevice());
  const ready = !!doc && loadedId === projectId;

  useEffect(() => {
    let live = true;
    useEditor.getState().reset();
    (async () => {
      try {
        const [p] = await Promise.all([api.project(projectId), useImages.getState().loaded ? null : useImages.getState().load()]);
        if (!live) return;
        p.doc = migrateDoc(p.doc);
        useEditor.getState().load(p);
        const d = await drafts.get(projectId);
        if (live && d && JSON.stringify(d.doc) !== JSON.stringify(p.doc)) setDraft(d);
        else if (d) drafts.delete(projectId);
      } catch (e) {
        if (live) setError(e instanceof ApiError && e.status === 404 ? 'Project not found.' : (e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [projectId]);

  useAutosave(ready ? projectId : null);
  useShortcuts(ready);

  // Returning from Google's consent screen (?gphotos=connected|resume) or a reload mid-import.
  useEffect(() => {
    if (!ready) return;
    const q = new URLSearchParams(location.search);
    const g = q.get('gphotos');
    if (g) {
      history.replaceState(null, '', location.pathname);
      useSession.getState().refresh();
      if (g === 'connected') {
        useToasts.getState().push({
          kind: 'success',
          text: 'Google Photos connected.',
          action: { label: 'Choose photos', run: () => useGPhotos.getState().start(addHashesToTray) },
        }, 15000);
      } else if (g === 'denied') toast.warn('Google Photos access was not granted');
      else if (g === 'scope_missing') toast.warn('Please tick the Google Photos permission to import photos');
    }
    useGPhotos.getState().resume(addHashesToTray);
  }, [ready]);

  if (error)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4">
        <p className="text-ink-300">{error}</p>
        <a className="text-coral-400 underline" {...linkProps('/')}>
          Back to projects
        </a>
      </div>
    );
  if (!ready)
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="h-8 w-8" />
      </div>
    );

  const st = useEditor.getState();
  return (
    <div className="flex h-full flex-col">
      <header className="pt-safe relative z-40 flex items-center gap-1 border-b border-white/5 bg-ink-850 px-2 py-1.5">
        <IconButton label="Back to projects" onClick={() => navigate('/')}>
          <Icon name="back" />
        </IconButton>
        <input
          aria-label="Project name"
          className="h-9 min-w-0 max-w-56 flex-1 rounded-lg bg-transparent px-2 text-sm font-semibold outline-none hover:bg-white/5 focus:bg-ink-700"
          value={name}
          onChange={(e) => st.rename(e.target.value)}
        />
        <SaveIndicator />
        <span className="flex-1" />
        <IconButton label={`Undo (${isMac() ? '⌘' : 'Ctrl+'}Z)`} disabled={!canUndo} onClick={st.undo}>
          <Icon name="undo" />
        </IconButton>
        <IconButton label="Redo" disabled={!canRedo} onClick={st.redo}>
          <Icon name="redo" />
        </IconButton>
        <IconButton label="Preview" onClick={() => setPreview(true)}>
          <Icon name="eye" />
        </IconButton>
        <div className="relative">
          <IconButton label="More" onClick={() => setMenu(!menu)}>
            <Icon name="more" />
          </IconButton>
          {menu && (
            <div className="absolute right-0 top-11 z-30 w-56 rounded-xl bg-ink-700 p-1 text-sm shadow-xl" onMouseLeave={() => setMenu(false)}>
              {[
                ['Save as template', () => setSaveTpl(true)],
                ['Template library', () => navigate('/templates')],
                ['Settings', () => navigate('/settings')],
              ].map(([label, fn]) => (
                <button key={label as string} className="block w-full rounded-lg px-3 py-2.5 text-left hover:bg-white/10" onClick={() => (setMenu(false), (fn as () => void)())}>
                  {label as string}
                </button>
              ))}
            </div>
          )}
        </div>
        <Button variant="primary" className="ml-1" onClick={() => setExporting(true)}>
          <Icon name="download" className="h-4 w-4" />
          <span className="hidden sm:inline">Export</span>
        </Button>
      </header>
      <ConflictBanner />

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-1 overflow-x-auto border-b border-white/5 bg-ink-900 px-2 py-1 no-scrollbar">
            <Button variant="ghost" onClick={() => setPicker(true)}>
              <Icon name="grid" className="h-4 w-4" /> Layout
            </Button>
            <Button variant="ghost" onClick={() => addLayer('image')}>
              <Icon name="image" className="h-4 w-4" /> Frame
            </Button>
            <Button variant="ghost" onClick={() => addLayer('text')}>
              <Icon name="text" className="h-4 w-4" /> Text
            </Button>
            <Button variant="ghost" onClick={() => addLayer('rect')}>
              <Icon name="square" className="h-4 w-4" /> Shape
            </Button>
            <span className="flex-1" />
            {cropTarget && (
              <Button variant="primary" onClick={() => st.setCrop(null)}>
                <Icon name="check" className="h-4 w-4" /> Done
              </Button>
            )}
            <IconButton label="Properties" active={panel} onClick={() => setPanel(!panel)}>
              <Icon name="settings" />
            </IconButton>
          </div>
          <div className="relative min-h-0 flex-1 bg-ink-950">
            <StripCanvas />
          </div>
          <SlideStrip />
          <div className="pb-safe">
            <PhotoTray />
          </div>
        </div>
        {panel && (
          <aside className="fixed inset-x-0 bottom-0 z-30 max-h-[55vh] overflow-y-auto rounded-t-2xl border-t border-white/10 bg-ink-850 p-4 shadow-2xl md:static md:max-h-none md:w-72 md:rounded-none md:border-l md:border-t-0 md:shadow-none">
            <div className="mb-2 flex justify-end md:hidden">
              <IconButton label="Close properties" onClick={() => setPanel(false)}>
                <Icon name="x" />
              </IconButton>
            </div>
            <Inspector />
          </aside>
        )}
      </div>

      <LayoutPicker open={picker} onClose={() => setPicker(false)} />
      <ExportDialog open={exporting} onClose={() => setExporting(false)} />
      <SaveTemplateDialog open={saveTpl} onClose={() => setSaveTpl(false)} />
      <ImportDialog />
      {preview && <PreviewMode onClose={() => setPreview(false)} />}
      {draft && <DraftPrompt draft={draft} onDone={() => setDraft(null)} />}
    </div>
  );
}

