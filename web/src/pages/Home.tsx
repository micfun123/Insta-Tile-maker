import { useEffect, useState } from 'react';
import { api, type ProjectSummary, type Template } from '../api/client';
import { AppHeader } from '../components/AppHeader';
import { TemplateThumb } from '../components/TemplateThumb';
import { Button, Icon, Modal, Spinner } from '../components/ui';
import { navigate, linkProps } from '../lib/router';
import { emptyDoc } from '../model/ops';
import { applyTemplate } from '../model/template';
import type { Ratio } from '../model/types';
import { MAX_SLIDES } from '../model/types';
import { toast } from '../store/toast';

function NewProjectDialog({ open, onClose, initialTemplate }: { open: boolean; onClose: () => void; initialTemplate?: Template | null }) {
  const [name, setName] = useState('Untitled carousel');
  const [ratio, setRatio] = useState<Ratio>('4:5');
  const [slides, setSlides] = useState(3);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [tpl, setTpl] = useState<Template | null>(initialTemplate ?? null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTpl(initialTemplate ?? null);
    api.templates().then(setTemplates, () => setTemplates([]));
  }, [open, initialTemplate]);

  const create = async () => {
    setBusy(true);
    try {
      const doc = tpl ? applyTemplate(tpl.doc, []) : emptyDoc(ratio, slides);
      const p = await api.createProject(name, doc);
      navigate(`/p/${p.id}`);
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="New carousel" wide>
      <div className="flex flex-col gap-4">
        <input className="h-10 rounded-lg bg-ink-700 px-3 text-sm outline-none focus:ring-2 focus:ring-coral-500" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Start blank</h3>
          <div className="flex flex-wrap items-center gap-2">
            {(['1:1', '4:5', '3:4'] as Ratio[]).map((r) => (
              <button key={r} className={`h-10 rounded-lg px-4 text-sm ${!tpl && ratio === r ? 'bg-coral-500 text-white' : 'bg-ink-700'}`} onClick={() => (setRatio(r), setTpl(null))}>
                {r}
              </button>
            ))}
            <label className="ml-2 flex items-center gap-2 text-sm text-ink-300">
              Slides
              <input type="number" min={1} max={MAX_SLIDES} value={slides} onChange={(e) => (setSlides(Math.max(1, Math.min(MAX_SLIDES, Number(e.target.value) || 1))), setTpl(null))} className="h-10 w-16 rounded-lg bg-ink-700 px-2" />
            </label>
          </div>
        </div>
        <div>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">Or start from a template</h3>
          {!templates ? (
            <Spinner />
          ) : (
            <div className="grid max-h-72 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
              {templates.map((t) => (
                <button key={t.id} onClick={() => setTpl(t)} className={`flex flex-col items-center gap-2 rounded-xl p-2 ${tpl?.id === t.id ? 'bg-coral-500/20 ring-2 ring-coral-500' : 'bg-ink-800 hover:bg-ink-700'}`}>
                  <div className="flex h-16 w-full items-center justify-center">
                    <TemplateThumb doc={t.doc} src={t.hasThumb ? `/api/templates/${t.id}/thumb?v=${t.version}` : null} />
                  </div>
                  <span className="text-xs">{t.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={create}>
            {busy && <Spinner className="h-4 w-4" />} Create
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function Home() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [creating, setCreating] = useState(false);

  const load = () => api.projects().then(setProjects, (e) => toast.error(e.message));
  useEffect(() => {
    load();
  }, []);

  const rename = async (p: ProjectSummary) => {
    const name = prompt('Rename project', p.name);
    if (!name) return;
    try {
      const full = await api.project(p.id);
      await api.saveProject(p.id, { name, version: full.version });
      load();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const remove = async (p: ProjectSummary) => {
    if (!confirm(`Delete “${p.name}”? This cannot be undone.`)) return;
    await api.deleteProject(p.id).catch((e) => toast.error(e.message));
    load();
  };

  return (
    <div className="min-h-full">
      <AppHeader active="projects" />
      <main className="mx-auto max-w-6xl p-4">
        <div className="mb-4 flex items-center justify-between">
          <h1 className="text-xl font-semibold">Your carousels</h1>
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Icon name="plus" className="h-4 w-4" /> New carousel
          </Button>
        </div>
        {!projects ? (
          <Spinner />
        ) : projects.length === 0 ? (
          <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-ink-600 p-10 text-center text-ink-300">
            <p>No carousels yet.</p>
            <Button variant="primary" onClick={() => setCreating(true)}>
              Create your first carousel
            </Button>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {projects.map((p) => (
              <li key={p.id} className="group flex items-center gap-3 rounded-xl bg-ink-850 p-3 hover:bg-ink-800">
                <a {...linkProps(`/p/${p.id}`)} className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">{p.name}</span>
                  <span className="text-xs text-ink-400">Edited {new Date(p.updatedAt * 1000).toLocaleString()}</span>
                </a>
                <button className="rounded-lg px-2 py-1 text-xs text-ink-300 hover:bg-white/10" onClick={() => rename(p)}>
                  Rename
                </button>
                <button aria-label="Delete project" className="rounded-lg p-2 text-ink-300 hover:bg-white/10 hover:text-red-300" onClick={() => remove(p)}>
                  <Icon name="trash" className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </main>
      <NewProjectDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

export { NewProjectDialog };
