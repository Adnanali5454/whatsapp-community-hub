import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { AlertTriangle, CheckCircle2, Info, Loader2, Upload, X } from "lucide-react";

// ---- toasts
type ToastKind = "success" | "error" | "info";
interface ToastItem { id: number; kind: ToastKind; text: string }
const ToastCtx = createContext<(kind: ToastKind, text: string) => void>(() => {});
export const useToast = () => {
  const push = useContext(ToastCtx);
  return { success: (t: string) => push("success", t), error: (t: string) => push("error", t), info: (t: string) => push("info", t) };
};

// ---- confirm
type ConfirmFn = (o: { title: string; text?: string; confirm?: string; danger?: boolean }) => Promise<boolean>;
const ConfirmCtx = createContext<ConfirmFn>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);

export function UiProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const push = useCallback((kind: ToastKind, text: string) => {
    const id = ++seq.current;
    setItems((x) => [...x, { id, kind, text }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === "error" ? 7000 : 3500);
  }, []);
  const [ask, setAsk] = useState<{ o: Parameters<ConfirmFn>[0]; resolve: (v: boolean) => void } | null>(null);
  const confirm = useCallback<ConfirmFn>((o) => new Promise((resolve) => setAsk({ o, resolve })), []);
  return (
    <ToastCtx.Provider value={push}>
      <ConfirmCtx.Provider value={confirm}>
        {children}
        <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
          {items.map((t) => (
            <div key={t.id} className={clsx("pointer-events-auto flex items-start gap-2 rounded-lg border px-3 py-2 text-sm shadow-lg", t.kind === "error" ? "border-red-200 bg-red-50 text-red-900" : t.kind === "success" ? "border-green-200 bg-green-50 text-green-900" : "border-slate-200 bg-white text-slate-900")}>
              {t.kind === "error" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : t.kind === "success" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{t.text}</span>
            </div>
          ))}
        </div>
        {ask && (
          <Modal title={ask.o.title} onClose={() => { ask.resolve(false); setAsk(null); }} footer={
            <>
              <button className="btn-secondary" onClick={() => { ask.resolve(false); setAsk(null); }}>Cancel</button>
              <button className={ask.o.danger ? "btn-danger" : "btn-primary"} onClick={() => { ask.resolve(true); setAsk(null); }}>{ask.o.confirm ?? "Confirm"}</button>
            </>}>
            {ask.o.text && <p className="text-sm text-slate-600 dark:text-slate-300">{ask.o.text}</p>}
          </Modal>
        )}
      </ConfirmCtx.Provider>
    </ToastCtx.Provider>
  );
}

// ---- overlays
function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
}

export function Modal({ title, children, footer, onClose, wide }: { title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className={clsx("card flex max-h-[90vh] w-full flex-col", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800"><h2 className="text-base font-semibold">{title}</h2><button className="btn-ghost !p-1.5" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button></div>
        <div className="overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ title, children, footer, onClose, wide }: { title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean }) {
  useEscape(onClose);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className={clsx("flex h-full w-full flex-col bg-white shadow-2xl dark:bg-slate-900", wide ? "max-w-2xl" : "max-w-md")}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800"><h2 className="text-base font-semibold">{title}</h2><button className="btn-ghost !p-1.5" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button></div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 px-5 py-3 dark:border-slate-800">{footer}</div>}
      </div>
    </div>
  );
}

// ---- small pieces
export function Spinner({ label }: { label?: string }) {
  return <div className="flex items-center gap-2 py-6 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> {label ?? "Loading..."}</div>;
}

export function Empty({ title, text, action }: { title: string; text?: string; action?: ReactNode }) {
  return <div className="rounded-xl border border-dashed border-slate-300 px-6 py-10 text-center dark:border-slate-700"><div className="font-medium">{title}</div>{text && <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{text}</p>}{action && <div className="mt-4">{action}</div>}</div>;
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  return <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><div>{error instanceof Error ? error.message : "Something went wrong."}</div>{retry && <button className="mt-2 underline" onClick={retry}>Try again</button>}</div>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return <div className="mb-5 flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>{subtitle && <p className="mt-1 max-w-2xl text-sm text-slate-500">{subtitle}</p>}</div>{actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}</div>;
}

const TONES: Record<string, string> = {
  green: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200", blue: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200", amber: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  red: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200", orange: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200", slate: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300", violet: "bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200",
};
export const Badge = ({ tone = "slate", children, className }: { tone?: keyof typeof TONES | string; children: ReactNode; className?: string }) => <span className={clsx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", TONES[tone] ?? TONES.slate, className)}>{children}</span>;

export const STATUS_TONE: Record<string, string> = { draft: "slate", scheduled: "blue", sending: "amber", sent: "green", failed: "red", missed: "orange", cancelled: "slate", connected: "green", waiting_scan: "amber", connecting: "amber", error: "red", logged_out: "slate", not_linked: "slate", paused: "amber" };
export const STATUS_LABEL: Record<string, string> = { waiting_scan: "waiting for scan", logged_out: "logged out", not_linked: "not linked" };
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status] ?? "slate"}>{STATUS_LABEL[status] ?? status}</Badge>;

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return <div><label className="label" htmlFor={htmlFor}>{label}</label>{children}{hint && <p className="hint">{hint}</p>}</div>;
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={clsx("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition disabled:opacity-50", checked ? "bg-brand-600" : "bg-slate-300 dark:bg-slate-700")}>
      <span className={clsx("inline-block h-5 w-5 rounded-full bg-white shadow transition", checked ? "translate-x-5" : "translate-x-0.5")} />
    </button>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "good" | "bad" | "warn" }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={clsx("mt-1 text-2xl font-semibold", tone === "good" && "text-green-700 dark:text-green-400", tone === "bad" && "text-red-700 dark:text-red-400", tone === "warn" && "text-amber-700 dark:text-amber-400")}>{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string; count?: number }> }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800" role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} onClick={() => onChange(o.value)} className={clsx("rounded-md px-3 py-1.5 text-sm font-medium transition", o.value === value ? "bg-white shadow-sm dark:bg-slate-900" : "text-slate-600 hover:text-slate-900 dark:text-slate-400")}>
          {o.label}{o.count !== undefined && <span className="ml-1.5 text-xs text-slate-400">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A visible "Choose file" button with the chosen name beside it (the bare browser control is easy to miss). */
export function FilePick({ accept, onFile, label = "Choose file" }: { accept: string; onFile: (f: File | null) => void; label?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input ref={ref} type="file" accept={accept} className="sr-only" tabIndex={-1} onChange={(e) => { const f = e.target.files?.[0] ?? null; setName(f?.name ?? ""); onFile(f); }} />
      <button type="button" className="btn-secondary" onClick={() => ref.current?.click()}><Upload className="h-4 w-4" /> {name ? "Change file" : label}</button>
      <span className="max-w-60 truncate text-sm text-slate-500">{name || "No file chosen"}</span>
      {name && <button type="button" className="text-xs text-slate-500 underline hover:text-red-600" onClick={() => { setName(""); onFile(null); if (ref.current) ref.current.value = ""; }}>Remove</button>}
    </div>
  );
}

export function Spark({ values, className }: { values: number[]; className?: string }) {
  const max = Math.max(1, ...values);
  return <div className={clsx("flex h-8 items-end gap-0.5", className)} aria-hidden>{values.map((v, i) => <div key={i} className="w-1.5 rounded-t bg-brand-500/70" style={{ height: `${Math.max(6, (v / max) * 100)}%` }} />)}</div>;
}

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : `${v}%`);
