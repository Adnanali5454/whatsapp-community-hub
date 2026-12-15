import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OctagonAlert, Play } from "lucide-react";
import { api, errorText } from "../../lib/api";
import { ago } from "../../lib/time";
import { Badge, ErrorBox, PageHeader, Spinner, Stat, StatusBadge, useConfirm, useToast } from "../../lib/ui";

interface Status {
  version: string; node: string; uptimeSeconds: number; database: { ok: boolean; size: string }; worker: { running: boolean; ageSeconds: number | null; info: { connected?: number; numbers?: number } };
  users: number; groups: number; posts: Record<string, number>; accounts: Record<string, number>; overdue: number; pendingWebhooks: number; failedLast24h: number;
}

const dur = (s: number) => (s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);

export default function System() {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const st = useQuery({ queryKey: ["system-status"], queryFn: () => api.get<Status>("/system/status"), refetchInterval: 10_000 });
  const kill = useQuery({ queryKey: ["kill-switch"], queryFn: async () => (await api.get<{ settings: Array<{ key: string; value: unknown }> }>("/settings")).settings.find((s) => s.key === "kill_switch")?.value === true });
  const toggle = useMutation({ mutationFn: (on: boolean) => api.post("/system/kill-switch", { on }), onSuccess: () => { qc.invalidateQueries({ queryKey: ["kill-switch"] }); qc.invalidateQueries({ queryKey: ["settings"] }); }, onError: (e) => toast.error(errorText(e)) });
  const purge = useMutation({ mutationFn: () => api.post<{ removed: Record<string, number> }>("/system/purge"), onSuccess: (r) => toast.success(`Cleaned up: ${Object.entries(r.removed).map(([k, v]) => `${v} ${k}`).join(", ") || "nothing to remove"}`), onError: (e) => toast.error(errorText(e)) });
  if (st.isLoading) return <Spinner />;
  if (st.isError) return <ErrorBox error={st.error} retry={() => st.refetch()} />;
  const s = st.data!;
  const count = (o: Record<string, number>, k: string) => o[k] ?? 0;
  return (
    <div className="space-y-5">
      <PageHeader title="System" subtitle="Health of the platform and the emergency controls." />
      <div className={`card flex flex-wrap items-center justify-between gap-3 p-4 ${kill.data ? "border-red-300 bg-red-50 dark:bg-red-950/30" : ""}`}>
        <div className="flex items-start gap-3"><OctagonAlert className={`mt-0.5 h-5 w-5 ${kill.data ? "text-red-600" : "text-slate-400"}`} /><div><div className="font-medium">{kill.data ? "All sending is stopped" : "Emergency stop"}</div><p className="text-sm text-slate-500">{kill.data ? "Nothing is being sent from any number. Scheduled posts wait, and become Missed if they get too late." : "Stops all sending from every number at once, for example if WhatsApp warns about a number. Linked numbers stay connected."}</p></div></div>
        {kill.data ? <button className="btn-primary" onClick={() => toggle.mutate(false)}><Play className="h-4 w-4" /> Resume sending</button> : <button className="btn-danger" onClick={async () => { if (await confirm({ title: "Stop all sending?", text: "No number will send anything until you resume.", confirm: "Stop sending", danger: true })) toggle.mutate(true); }}>Stop all sending</button>}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Posting service" value={s.worker.running ? "Running" : "Not running"} tone={s.worker.running ? "good" : "bad"} sub={s.worker.ageSeconds === null ? "never reported" : `last seen ${s.worker.ageSeconds}s ago`} />
        <Stat label="Connected numbers" value={`${s.worker.info.connected ?? 0} of ${s.worker.info.numbers ?? 0}`} />
        <Stat label="Overdue posts" value={s.overdue} tone={s.overdue > 0 ? "warn" : "good"} sub="due but not sent yet" />
        <Stat label="Failed in 24 h" value={s.failedLast24h} tone={s.failedLast24h > 0 ? "bad" : "good"} />
        <Stat label="Version" value={s.version} sub={`Node ${s.node}`} />
        <Stat label="Up for" value={dur(s.uptimeSeconds)} />
        <Stat label="Database" value={s.database.size} tone={s.database.ok ? "good" : "bad"} />
        <Stat label="Waiting webhooks" value={s.pendingWebhooks} />
      </div>
      <div className="grid gap-5 md:grid-cols-3">
        <div className="card p-4"><div className="mb-2 font-medium">Numbers</div>{Object.entries(s.accounts).length ? <ul className="space-y-1 text-sm">{Object.entries(s.accounts).map(([k, v]) => <li key={k} className="flex justify-between"><StatusBadge status={k} /><b>{v}</b></li>)}</ul> : <p className="text-sm text-slate-500">None yet.</p>}</div>
        <div className="card p-4"><div className="mb-2 font-medium">Posts</div><ul className="space-y-1 text-sm">{["draft", "scheduled", "sent", "failed", "missed", "cancelled"].map((k) => <li key={k} className="flex justify-between"><StatusBadge status={k} /><b>{count(s.posts, k)}</b></li>)}</ul></div>
        <div className="card p-4"><div className="mb-2 font-medium">People and groups</div><ul className="space-y-1 text-sm"><li className="flex justify-between"><span>People</span><b>{s.users}</b></li><li className="flex justify-between"><span>Groups known</span><b>{s.groups}</b></li></ul></div>
      </div>
      <div className="card p-4">
        <div className="mb-1 font-medium">Housekeeping</div>
        <p className="mb-3 text-sm text-slate-500">Old activity, delivery history and webhook records are removed automatically every few hours according to Settings, Retention. You can run it now.</p>
        <div className="flex flex-wrap gap-2"><button className="btn-secondary" onClick={() => purge.mutate()} disabled={purge.isPending}>Clean up now</button><a className="btn-secondary" href="/api/system/export">Download configuration backup</a></div>
        <p className="mt-2 text-xs text-slate-500">The backup (owner only) holds people without passwords, numbers without logins, groups, templates, webhooks and changed settings. Back the database up for posts and statistics.</p>
        {!s.worker.running && <p className="mt-3 text-sm text-amber-700">The posting service is not running, so automatic clean-up and sending are paused. Start the <Badge>worker</Badge> container (see the README). Last seen {s.worker.ageSeconds === null ? "never" : ago(new Date(Date.now() - (s.worker.ageSeconds ?? 0) * 1000).toISOString())}.</p>}
      </div>
    </div>
  );
}
