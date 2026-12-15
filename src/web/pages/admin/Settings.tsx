import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { History, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { api, errorText } from "../../lib/api";
import { fmt } from "../../lib/time";
import { useAuth } from "../../lib/auth";
import type { SettingView } from "../../lib/types";
import { Badge, ErrorBox, Modal, PageHeader, Spinner, Tabs, Toggle, useToast } from "../../lib/ui";

type Draft = Record<string, string | number | boolean>;

export default function Settings() {
  const toast = useToast();
  const qc = useQueryClient();
  const { config } = useAuth();
  const q = useQuery({ queryKey: ["settings"], queryFn: () => api.get<{ groups: string[]; settings: SettingView[] }>("/settings") });
  const [tab, setTab] = useState("");
  const [draft, setDraft] = useState<Draft>({});
  const [clear, setClear] = useState<string[]>([]);
  const [history, setHistory] = useState<SettingView | null>(null);
  const save = useMutation({
    mutationFn: () => api.put<{ changed: string[] }>("/settings", { changes: draft, clear }),
    onSuccess: (r) => { toast.success(r.changed.length ? `Saved ${r.changed.length} setting${r.changed.length > 1 ? "s" : ""}` : "Nothing changed"); setDraft({}); setClear([]); qc.invalidateQueries({ queryKey: ["settings"] }); qc.invalidateQueries({ queryKey: ["public-config"] }); qc.invalidateQueries({ queryKey: ["kill-switch"] }); },
    onError: (e) => toast.error(errorText(e)),
  });
  const reset = useMutation({ mutationFn: (key: string) => api.post("/settings/reset", { key }), onSuccess: () => { toast.success("Back to the default"); qc.invalidateQueries({ queryKey: ["settings"] }); }, onError: (e) => toast.error(errorText(e)) });
  const byGroup = useMemo(() => { const m = new Map<string, SettingView[]>(); for (const s of q.data?.settings ?? []) m.set(s.group, [...(m.get(s.group) ?? []), s]); return m; }, [q.data]);
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorBox error={q.error} retry={() => q.refetch()} />;
  const groups = q.data!.groups;
  const active = tab || groups[0];
  const dirty = Object.keys(draft).length + clear.length;
  const valueOf = (s: SettingView) => (s.key in draft ? draft[s.key] : s.value);
  const set = (s: SettingView, v: string | number | boolean) => setDraft({ ...draft, [s.key]: v });
  return (
    <div className="pb-20">
      <PageHeader title="Settings" subtitle="Every option of the platform lives here. Changes apply within seconds, with no restart, unless marked. Secrets are stored encrypted and never shown again." />
      <div className="card mb-5 p-4 text-sm">
        <div className="mb-1 font-medium">Server environment</div>
        <p className="text-slate-600 dark:text-slate-300">Only two values live outside this panel, because they are needed before the database can be read: <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">DATABASE_URL</code> (where the data is) and <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">MASTER_KEY</code> (decrypts everything stored here). Keep a copy of the master key outside the server; without it saved secrets and linked numbers must be entered again.</p>
      </div>
      <Tabs value={active} onChange={setTab} options={groups.map((g) => ({ value: g, label: g, count: (byGroup.get(g) ?? []).filter((s) => s.changed).length || undefined }))} />
      <div className="card divide-y divide-slate-100 dark:divide-slate-800">
        {(byGroup.get(active) ?? []).map((s) => {
          const isDirty = s.key in draft || clear.includes(s.key);
          return (
            <div key={s.key} className={clsx("grid gap-3 p-4 md:grid-cols-[1fr_280px]", isDirty && "bg-amber-50/60 dark:bg-amber-950/20")}>
              <div>
                <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{s.label}</span>{s.changed && <Badge tone="blue">changed</Badge>}{s.restart && <Badge tone="amber">needs restart</Badge>}{s.secret && <Badge tone="violet">secret</Badge>}</div>
                {s.description && <p className="mt-0.5 text-sm text-slate-500">{s.description}</p>}
                <div className="mt-1 flex gap-3 text-xs text-slate-400"><code>{s.key}</code>{s.changed && !s.secret && <span>default: {String(s.default) || "empty"}</span>}</div>
              </div>
              <div className="space-y-1.5">
                <Control s={s} value={valueOf(s)} onChange={(v) => set(s, v)} cleared={clear.includes(s.key)} />
                <div className="flex gap-3 text-xs">
                  {s.changed && <button className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900" onClick={() => reset.mutate(s.key)}><RotateCcw className="h-3 w-3" /> Reset</button>}
                  <button className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-900" onClick={() => setHistory(s)}><History className="h-3 w-3" /> History</button>
                  {s.secret && s.hasValue && <button className="text-red-600 hover:underline" onClick={() => setClear(clear.includes(s.key) ? clear.filter((x) => x !== s.key) : [...clear, s.key])}>{clear.includes(s.key) ? "Keep it" : "Remove saved value"}</button>}
                </div>
              </div>
            </div>
          );
        })}
        {active === "Email" && <TestRow kind="email" />}
        {active === "AI" && <TestRow kind="ai" />}
      </div>
      {dirty > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3"><span className="text-sm">{dirty} unsaved change{dirty > 1 ? "s" : ""}</span><div className="flex gap-2"><button className="btn-secondary" onClick={() => { setDraft({}); setClear([]); }}>Discard</button><button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>Save changes</button></div></div>
        </div>
      )}
      {history && <HistoryModal s={history} tz={config.timezone} onClose={() => setHistory(null)} />}
    </div>
  );
}

function Control({ s, value, onChange, cleared }: { s: SettingView; value: string | number | boolean; onChange: (v: string | number | boolean) => void; cleared: boolean }) {
  if (s.type === "boolean") return <Toggle checked={value === true} onChange={onChange} label={s.label} />;
  if (s.type === "select") return <select className="input" value={String(value)} onChange={(e) => onChange(e.target.value)}>{s.options?.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
  if (s.type === "number") return <div className="flex items-center gap-2"><input className="input" type="number" min={s.min} max={s.max} step={s.max !== undefined && s.max <= 2 ? 0.05 : 1} value={String(value)} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />{s.unit && <span className="text-sm text-slate-500">{s.unit}</span>}</div>;
  if (s.type === "time") return <input className="input" type="time" value={String(value)} onChange={(e) => onChange(e.target.value)} />;
  if (s.type === "secret") return <input className="input" type="password" autoComplete="new-password" disabled={cleared} placeholder={cleared ? "Will be removed" : s.hasValue ? "Saved. Type to replace." : "Not set"} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />;
  if (s.type === "text") return <textarea className="input min-h-28 text-xs" value={String(value)} onChange={(e) => onChange(e.target.value)} />;
  return <input className="input" value={String(value)} onChange={(e) => onChange(e.target.value)} placeholder={s.type === "list" ? "comma separated" : ""} />;
}

function HistoryModal({ s, tz, onClose }: { s: SettingView; tz: string; onClose: () => void }) {
  const q = useQuery({ queryKey: ["setting-history", s.key], queryFn: async () => (await api.get<{ history: Array<{ id: number; at: string; oldValue: string; newValue: string; changedBy: string }> }>(`/settings/history?key=${s.key}`)).history });
  return (
    <Modal title={`History: ${s.label}`} onClose={onClose} footer={<button className="btn-secondary" onClick={onClose}>Close</button>}>
      {q.isLoading ? <Spinner /> : !q.data?.length ? <p className="text-sm text-slate-500">Never changed from the default.</p> : <ul className="space-y-2 text-sm">{q.data.map((h) => <li key={h.id}><div className="text-xs text-slate-500">{fmt(h.at, tz, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} · {h.changedBy}</div><div><span className="text-slate-500 line-through">{h.oldValue || "empty"}</span> to <b>{h.newValue || "empty"}</b></div></li>)}</ul>}
    </Modal>
  );
}

function TestRow({ kind }: { kind: "email" | "ai" }) {
  const toast = useToast();
  const { me } = useAuth();
  const [to, setTo] = useState(me?.email ?? "");
  const run = useMutation({ mutationFn: () => (kind === "email" ? api.post("/settings/test-email", { to }) : api.post<{ model: string }>("/settings/test-ai")), onSuccess: (r) => toast.success(kind === "email" ? "Test email sent" : `The AI service answered (${(r as { model?: string }).model ?? "ok"})`), onError: (e) => toast.error(errorText(e)) });
  return (
    <div className="flex flex-wrap items-center gap-2 bg-slate-50 p-4 dark:bg-slate-800/40">
      {kind === "email" && <input className="input !w-64" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Send the test to" />}
      <button className="btn-secondary" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? "Testing..." : kind === "email" ? "Send a test email" : "Test the AI connection"}</button>
      <span className="text-xs text-slate-500">Save your changes first: the test uses the saved settings.</span>
    </div>
  );
}
