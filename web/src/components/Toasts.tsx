import { useToasts } from '../store/toast';

const colors = {
  info: 'bg-ink-700',
  success: 'bg-emerald-700',
  warn: 'bg-amber-700',
  error: 'bg-red-700',
};

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex flex-col items-center gap-2 px-3" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-xl px-4 py-2.5 text-sm text-white shadow-lg ${colors[t.kind]}`}>
          <span className="flex-1">{t.text}</span>
          {t.action && (
            <button className="font-semibold underline" onClick={() => (t.action!.run(), dismiss(t.id))}>
              {t.action.label}
            </button>
          )}
          <button aria-label="Dismiss" className="opacity-70 hover:opacity-100" onClick={() => dismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
