import { useEffect, useRef, useState } from 'react';
import { api, type ProjectSummary, type Template } from '../api/client';
import { AppHeader } from '../components/AppHeader';
import { TemplateThumb } from '../components/TemplateThumb';
import { Button, Icon, Modal, Spinner } from '../components/ui';
import { downloadBlob, stripThumbnail } from '../lib/export';
import { navigate } from '../lib/router';
import { migrateDoc } from '../model/migrate';
import { applyTemplate, exportTemplateFile, parseTemplateFile } from '../model/template';
import { toast } from '../store/toast';
import { NewProjectDialog } from './Home';

function ShareDialog({ t, onClose, onChange }: { t: Template; onClose: () => void; onChange: () => void }) {
  const [url, setUrl] = useState<string | null>(t.shareId ? `${location.origin}/t/${t.shareId}` : null);
  const [busy, setBusy] = useState(false);
  const share = async () => {
    setBusy(true);
    try {
      const r = await api.shareTemplate(t.id);
      setUrl(r.url);
      onChange();
    } finally {
      setBusy(false);
    }
  };
  const revoke = async () => {
    await api.unshareTemplate(t.id);
    setUrl(null);
    onChange();
    toast.info('Share link revoked');
  };
  return (
    <Modal open onClose={onClose} title={`Share “${t.name}”`}>
      {url ? (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-ink-300">Anyone with this link can preview the layout and import it into their own templates. Your photos are never shared.</p>
          <div className="flex gap-2">
            <input readOnly value={url} className="h-10 flex-1 rounded-lg bg-ink-700 px-3 text-sm" onFocus={(e) => e.target.select()} />
            <Button onClick={() => navigator.clipboard.writeText(url).then(() => toast.success('Link copied'))}>Copy</Button>
          </div>
          <Button variant="danger" onClick={revoke}>
            Revoke link
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <p className="text-ink-300">Create a public, read-only link to this template.</p>
          <Button variant="primary" disabled={busy} onClick={share}>
            <Icon name="link" className="h-4 w-4" /> Create share link
          </Button>
        </div>
      )}
    </Modal>
  );
}

function ApplyDialog({ t, onClose }: { t: Template; onClose: () => void }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  useEffect(() => {
    api.projects().then(setProjects, () => setProjects([]));
  }, []);
  const apply = async (p: ProjectSummary) => {
    if (!confirm(`Replace the layout of “${p.name}”? Its photo tray is kept and placeholders are filled in reading order.`)) return;
    try {
      const full = await api.project(p.id);
      const doc = applyTemplate(t.doc, migrateDoc(full.doc).tray);
      await api.saveProject(p.id, { doc, version: full.version });
      navigate(`/p/${p.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Modal open onClose={onClose} title={`Apply “${t.name}” to…`}>
      {!projects ? (
        <Spinner />
      ) : projects.length === 0 ? (
        <p className="text-sm text-ink-300">No projects yet.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {projects.map((p) => (
            <li key={p.id}>
              <button className="w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-white/10" onClick={() => apply(p)}>
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

export function TemplatesPage() {
  const [list, setList] = useState<Template[] | null>(null);
  const [sharing, setSharing] = useState<Template | null>(null);
  const [applying, setApplying] = useState<Template | null>(null);
  const [newFrom, setNewFrom] = useState<Template | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = () => api.templates().then(setList, (e) => toast.error(e.message));
  useEffect(() => {
    load();
  }, []);

  const rename = async (t: Template) => {
    const name = prompt('Rename template', t.name);
    if (!name) return;
    await api.updateTemplate(t.id, { name, version: t.version }).catch((e) => toast.error(e.message));
    load();
  };
  const duplicate = async (t: Template) => {
    const thumb = await stripThumbnail(t.doc, new Map()).catch(() => undefined);
    await api.createTemplate(`${t.name} copy`, t.doc, thumb).catch((e) => toast.error(e.message));
    load();
  };
  const remove = async (t: Template) => {
    if (!confirm(`Delete template “${t.name}”?`)) return;
    await api.deleteTemplate(t.id).catch((e) => toast.error(e.message));
    load();
  };
  const exportFile = (t: Template) => downloadBlob(new Blob([exportTemplateFile(t.name, t.doc)], { type: 'application/json' }), `${t.name.replace(/[^\w\- ]+/g, '') || 'template'}.carousel-template.json`);
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const { name, doc } = parseTemplateFile(await f.text());
      const thumb = await stripThumbnail(doc, new Map()).catch(() => undefined);
      await api.createTemplate(name, doc, thumb);
      toast.success(`Imported “${name}”`);
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="min-h-full">
      <AppHeader active="templates" />
      <main className="mx-auto max-w-6xl p-4">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">Template library</h1>
          <Button onClick={() => fileRef.current?.click()}>
            <Icon name="upload" className="h-4 w-4" /> Import JSON
          </Button>
          <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => (importFile(e.target.files?.[0]), (e.target.value = ''))} />
        </div>
        {!list ? (
          <Spinner />
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((t) => (
              <li key={t.id} className="flex flex-col gap-3 rounded-xl bg-ink-850 p-3">
                <div className="flex h-28 items-center justify-center rounded-lg bg-ink-800 p-2">
                  <TemplateThumb doc={t.doc} src={t.hasThumb ? `/api/templates/${t.id}/thumb?v=${t.version}` : null} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
                  {t.isBuiltin && <span className="rounded bg-ink-700 px-1.5 py-0.5 text-[10px] uppercase text-ink-300">Built-in</span>}
                  {t.shareId && <span className="rounded bg-sky-900 px-1.5 py-0.5 text-[10px] uppercase text-sky-200">Shared</span>}
                </div>
                <p className="text-xs text-ink-400">
                  {t.doc.slideCount} slide{t.doc.slideCount > 1 ? 's' : ''} · {t.doc.ratio}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  <Button variant="primary" className="flex-1" onClick={() => setNewFrom(t)}>
                    New project
                  </Button>
                  <Button className="flex-1" onClick={() => setApplying(t)}>
                    Apply to…
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1 text-xs">
                  {!t.isBuiltin && (
                    <button className="rounded-lg px-2 py-1.5 hover:bg-white/10" onClick={() => rename(t)}>
                      Rename
                    </button>
                  )}
                  <button className="rounded-lg px-2 py-1.5 hover:bg-white/10" onClick={() => duplicate(t)}>
                    Duplicate
                  </button>
                  {!t.isBuiltin && (
                    <button className="rounded-lg px-2 py-1.5 hover:bg-white/10" onClick={() => setSharing(t)}>
                      Share
                    </button>
                  )}
                  <button className="rounded-lg px-2 py-1.5 hover:bg-white/10" onClick={() => exportFile(t)}>
                    Export JSON
                  </button>
                  {!t.isBuiltin && (
                    <button className="rounded-lg px-2 py-1.5 text-red-300 hover:bg-white/10" onClick={() => remove(t)}>
                      Delete
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </main>
      {sharing && <ShareDialog t={sharing} onClose={() => setSharing(null)} onChange={load} />}
      {applying && <ApplyDialog t={applying} onClose={() => setApplying(null)} />}
      <NewProjectDialog open={!!newFrom} initialTemplate={newFrom} onClose={() => setNewFrom(null)} />
    </div>
  );
}
