import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, ChevronRight, Pause, Play, Plus, RefreshCw, Settings2, Smartphone, Trash2, Unplug, Users } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";
import { api, errorText } from "../lib/api";
import { useAuth } from "../lib/auth";
import { ago, fmt } from "../lib/time";
import type { Account, Group } from "../lib/types";
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, StatusBadge, Tabs, Toggle, useConfirm, useToast } from "../lib/ui";

export default function Numbers() {
  const { can } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [linking, setLinking] = useState<Account | null>(null);
  const q = useQuery({ queryKey: ["accounts"], queryFn: async () => (await api.get<{ accounts: Account[] }>("/accounts")).accounts, refetchInterval: 5000 });
  const add = useMutation({
    mutationFn: (label: string) => api.post<{ account: Account }>("/accounts", { label }),
    onSuccess: (r) => { setAdding(false); qc.invalidateQueries({ queryKey: ["accounts"] }); setLinking(r.account); },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <div>
      <PageHeader title="Numbers and groups" subtitle="Link a WhatsApp number, then choose which of its groups and communities Community Hub may post to. Use a dedicated number: automated posting is not officially supported by WhatsApp." actions={can("editor") && <button className="btn-primary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add a number</button>} />
      {q.isLoading ? <Spinner /> : q.isError ? <ErrorBox error={q.error} retry={() => q.refetch()} /> : !q.data?.length ? (
        <Empty title="No numbers yet" text="Add a number, then scan the QR code in WhatsApp under Linked devices." action={can("editor") ? <button className="btn-primary" onClick={() => setAdding(true)}>Add a number</button> : undefined} />
      ) : (
        <div className="space-y-4">{q.data.map((a) => <NumberCard key={a.id} a={a} onLink={() => setLinking(a)} />)}</div>
      )}
      {adding && <AddDialog onClose={() => setAdding(false)} onAdd={(l) => add.mutate(l)} busy={add.isPending} />}
      {linking && <LinkDialog account={linking} onClose={() => { setLinking(null); qc.invalidateQueries({ queryKey: ["accounts"] }); }} />}
    </div>
  );
}

function AddDialog({ onClose, onAdd, busy }: { onClose: () => void; onAdd: (label: string) => void; busy: boolean }) {
  const [label, setLabel] = useState("");
  return (
    <Modal title="Add a number" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!label.trim() || busy} onClick={() => onAdd(label)}>Continue to linking</button></>}>
      <Field label="Name for this number" hint="For example: Events team phone. Only you and the people you share it with see this."><input className="input" autoFocus value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && label.trim() && onAdd(label)} /></Field>
    </Modal>
  );
}

function NumberCard({ a, onLink }: { a: Account; onLink: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { config } = useAuth();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [members, setMembers] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["accounts"] });
  const act = useMutation({ mutationFn: (p: { path: string; method?: "post" | "del"; ok?: string }) => (p.method === "del" ? api.del(p.path) : api.post(p.path)), onSuccess: (_r, p) => { if (p.ok) toast.success(p.ok); refresh(); }, onError: (e) => toast.error(errorText(e)) });
  const manage = a.access === "manage";
  const linked = a.status === "connected";
  return (
    <div className="card">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <button className="flex min-w-0 items-center gap-3 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-700/20"><Smartphone className="h-5 w-5" /></span>
          <span className="min-w-0"><span className="block truncate font-medium">{a.label}</span><span className="block truncate text-xs text-slate-500">{a.phone ? `+${a.phone} · ` : ""}{a.ownerName ? `owner ${a.ownerName} · ` : ""}seen {ago(a.lastSeenAt)} · {a.groups ?? 0} groups · {a.sentLast24h ?? 0} sent in 24 h</span></span>
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {a.paused && <Badge tone="amber">paused</Badge>}
          <StatusBadge status={a.status} />
          {manage && !linked && <button className="btn-primary" onClick={onLink}>{a.status === "waiting_scan" ? "Show QR code" : "Link"}</button>}
          {manage && linked && (
            <>
              <button className="btn-secondary" onClick={() => act.mutate({ path: `/accounts/${a.id}/test`, ok: "Test requested. The result appears here in a few seconds." })}>Send test to myself</button>
              {a.paused ? <button className="btn-secondary" onClick={() => act.mutate({ path: `/accounts/${a.id}/resume`, ok: "Resumed" })}><Play className="h-4 w-4" /> Resume</button> : <button className="btn-secondary" onClick={() => act.mutate({ path: `/accounts/${a.id}/pause`, ok: "Paused: nothing will be sent from this number" })}><Pause className="h-4 w-4" /> Pause</button>}
            </>
          )}
          {manage && <button className="btn-ghost !p-2" onClick={() => setSettings(true)} aria-label="Number settings"><Settings2 className="h-4 w-4" /></button>}
          {manage && <button className="btn-ghost !p-2" onClick={() => setMembers(true)} aria-label="Who can use this number"><Users className="h-4 w-4" /></button>}
          {manage && linked && <button className="btn-ghost !p-2" aria-label="Log out this number" onClick={async () => { if (await confirm({ title: `Log out ${a.label}?`, text: "The number is removed from WhatsApp linked devices and its draft and scheduled posts are cancelled.", confirm: "Log out", danger: true })) act.mutate({ path: `/accounts/${a.id}/unlink`, ok: "Logged out" }); }}><Unplug className="h-4 w-4" /></button>}
          {manage && <button className="btn-ghost !p-2 text-red-600" aria-label="Delete number" onClick={async () => { if (await confirm({ title: `Delete ${a.label}?`, text: "This removes the number, its groups and all its posts. Statistics for it are lost.", confirm: "Delete", danger: true })) act.mutate({ path: `/accounts/${a.id}`, method: "del", ok: "Deleted" }); }}><Trash2 className="h-4 w-4" /></button>}
        </div>
      </div>
      {(a.paused || a.lastError || a.testResult) && (
        <div className="space-y-1 border-t border-slate-100 px-4 py-2 text-sm dark:border-slate-800">
          {a.paused && <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {a.pausedReason || "Paused."}</div>}
          {a.lastError && !linked && <div className="text-red-700 dark:text-red-400">{a.lastError}</div>}
          {a.testResult && <div className="text-slate-600 dark:text-slate-300">{a.testResult}</div>}
        </div>
      )}
      {open && <div className="border-t border-slate-100 p-4 dark:border-slate-800"><GroupsPanel account={a} tz={config.timezone} /></div>}
      {settings && <SettingsDialog a={a} onClose={() => { setSettings(false); refresh(); }} />}
      {members && <MembersDialog a={a} onClose={() => setMembers(false)} />}
    </div>
  );
}

function SettingsDialog({ a, onClose }: { a: Account; onClose: () => void }) {
  const toast = useToast();
  const [label, setLabel] = useState(a.label);
  const [limit, setLimit] = useState(a.dailyLimit === null ? "" : String(a.dailyLimit));
  const m = useMutation({ mutationFn: () => api.patch(`/accounts/${a.id}`, { label, dailyLimit: limit.trim() === "" ? null : Number(limit) }), onSuccess: () => { toast.success("Saved"); onClose(); }, onError: (e) => toast.error(errorText(e)) });
  return (
    <Modal title="Number settings" onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={() => m.mutate()} disabled={m.isPending}>Save</button></>}>
      <div className="space-y-4">
        <Field label="Name"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
        <Field label="Posts per day for this number" hint="Leave empty to use the platform limit from Settings. A new number is warmed up automatically, so its real limit starts lower."><input className="input" type="number" min={1} max={500} value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="Platform default" /></Field>
      </div>
    </Modal>
  );
}

function MembersDialog({ a, onClose }: { a: Account; onClose: () => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<Array<{ userId: string; access: "manage" | "post" | "view" }>>([]);
  const [loaded, setLoaded] = useState(false);
  const dir = useQuery({ queryKey: ["directory"], queryFn: async () => (await api.get<{ people: Array<{ id: string; email: string; name: string }> }>("/directory")).people });
  useEffect(() => { void api.get<{ members: Array<{ userId: string; access: "manage" | "post" | "view" }> }>(`/accounts/${a.id}/members`).then((r) => { setRows(r.members); setLoaded(true); }); }, [a.id]);
  const save = useMutation({ mutationFn: () => api.put(`/accounts/${a.id}/members`, { members: rows }), onSuccess: () => { toast.success("Saved"); onClose(); }, onError: (e) => toast.error(errorText(e)) });
  const people = dir.data ?? [];
  const free = people.filter((p) => !rows.some((r) => r.userId === p.id) && p.id !== a.ownerId);
  const label = (id: string) => { const p = people.find((x) => x.id === id); return p ? p.name || p.email : id; };
  return (
    <Modal title={`Who can use ${a.label}`} onClose={onClose} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>Save</button></>}>
      <p className="mb-3 text-sm text-slate-500">Owners and administrators always have full access. Add others to let them post or only view results. Viewers can never post.</p>
      {!loaded ? <Spinner /> : (
        <div className="space-y-2">
          {rows.map((r) => (
            <div key={r.userId} className="flex items-center gap-2"><span className="flex-1 truncate text-sm">{label(r.userId)}</span>
              <select className="input !w-auto" value={r.access} onChange={(e) => setRows(rows.map((x) => (x.userId === r.userId ? { ...x, access: e.target.value as "manage" | "post" | "view" } : x)))}><option value="manage">Manage</option><option value="post">Post</option><option value="view">View only</option></select>
              <button className="btn-ghost !p-2" aria-label="Remove" onClick={() => setRows(rows.filter((x) => x.userId !== r.userId))}><Trash2 className="h-4 w-4" /></button></div>
          ))}
          {!rows.length && <p className="text-sm text-slate-500">Nobody else yet.</p>}
          {free.length > 0 && <select className="input mt-2" value="" onChange={(e) => e.target.value && setRows([...rows, { userId: e.target.value, access: "post" }])}><option value="">Add a person...</option>{free.map((p) => <option key={p.id} value={p.id}>{p.name || p.email} ({p.email})</option>)}</select>}
        </div>
      )}
    </Modal>
  );
}

function LinkDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const toast = useToast();
  const [method, setMethod] = useState<"qr" | "phone">("qr");
  const [phone, setPhone] = useState("");
  const [started, setStarted] = useState(account.status === "waiting_scan");
  const [img, setImg] = useState("");
  const start = useMutation({ mutationFn: () => api.post(`/accounts/${account.id}/link`, { method, phone }), onSuccess: () => setStarted(true), onError: (e) => toast.error(errorText(e)) });
  const st = useQuery({ queryKey: ["account-status", account.id], queryFn: async () => (await api.get<{ account: Account }>(`/accounts/${account.id}/status`)).account, enabled: started, refetchInterval: 2000 });
  const a = st.data;
  useEffect(() => { if (a?.qr) void QRCode.toDataURL(a.qr, { margin: 1, width: 260 }).then(setImg).catch(() => setImg("")); else setImg(""); }, [a?.qr]);
  useEffect(() => { if (a?.status === "connected") toast.success("Number linked"); }, [a?.status]);
  const done = a?.status === "connected";
  return (
    <Modal title={`Link ${account.label}`} onClose={onClose} footer={<button className="btn-secondary" onClick={onClose}>{done ? "Done" : "Close"}</button>}>
      {done ? (
        <div className="text-center"><div className="mb-2 text-lg font-medium text-green-700">Linked</div><p className="text-sm text-slate-500">+{a?.phone}. Groups are being read now. Open the number to switch on the groups you want to post to.</p></div>
      ) : !started ? (
        <div className="space-y-4">
          <Tabs value={method} onChange={setMethod} options={[{ value: "qr", label: "QR code" }, { value: "phone", label: "Phone number code" }]} />
          {method === "phone" && <Field label="The WhatsApp number" hint="With country code, digits only, for example 919812345678."><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>}
          <button className="btn-primary w-full" onClick={() => start.mutate()} disabled={start.isPending || (method === "phone" && phone.replace(/\D/g, "").length < 8)}>{method === "qr" ? "Show QR code" : "Get linking code"}</button>
        </div>
      ) : a?.pairCode ? (
        <div className="space-y-3 text-center"><div className="font-mono text-3xl font-semibold tracking-widest">{a.pairCode}</div><p className="text-sm text-slate-500">On the phone: WhatsApp, Settings, Linked devices, Link a device, then choose "Link with phone number instead" and type this code.</p></div>
      ) : img ? (
        <div className="space-y-3 text-center"><img src={img} alt="WhatsApp QR code" width={260} height={260} className="mx-auto rounded-lg border bg-white p-1" /><p className="text-sm text-slate-500">On the phone: WhatsApp, Settings, Linked devices, Link a device, then scan this code. It refreshes by itself.</p></div>
      ) : (
        <div>{a?.lastError && <p className="mb-2 text-sm text-red-600">{a.lastError}</p>}<Spinner label="Getting the code from WhatsApp..." /></div>
      )}
    </Modal>
  );
}

const KIND_LABEL: Record<string, string> = { group: "Group", community_announce: "Community announcements", community_parent: "Community", channel: "Channel" };

function GroupsPanel({ account, tz }: { account: Account; tz: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [only, setOnly] = useState<"all" | "on" | "off">("all");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const q = useQuery({ queryKey: ["groups", account.id], queryFn: async () => (await api.get<{ groups: Group[] }>(`/accounts/${account.id}/groups`)).groups, refetchInterval: 20_000 });
  const manage = account.access === "manage";
  const refresh = () => qc.invalidateQueries({ queryKey: ["groups", account.id] });
  const patch = useMutation({ mutationFn: (v: { id: string; postingEnabled?: boolean; tags?: string[] }) => api.patch(`/groups/${v.id}`, { postingEnabled: v.postingEnabled, tags: v.tags }), onSuccess: refresh, onError: (e) => toast.error(errorText(e)) });
  const bulk = useMutation({ mutationFn: (on: boolean) => api.post<{ updated: number }>("/groups/bulk", { accountId: account.id, ids: [...sel], postingEnabled: on }), onSuccess: (r) => { toast.success(`${r.updated} groups updated`); setSel(new Set()); refresh(); }, onError: (e) => toast.error(errorText(e)) });
  const re = useMutation({ mutationFn: () => api.post(`/accounts/${account.id}/refresh-groups`), onSuccess: () => toast.success("Reading the groups again") });
  const rows = useMemo(() => (q.data ?? []).filter((g) => (!search || g.name.toLowerCase().includes(search.toLowerCase()) || g.tags.some((t) => t.toLowerCase().includes(search.toLowerCase()))) && (only === "all" || (only === "on") === g.postingEnabled)), [q.data, search, only]);
  if (q.isLoading) return <Spinner />;
  if (!q.data?.length) return <p className="text-sm text-slate-500">{account.status === "connected" ? "Groups appear here a few seconds after linking." : "Link the number to see its groups."}</p>;
  const warn = (g: Group) => (g.kind === "group" && g.size <= 1 ? "Only you are in this group: WhatsApp refuses posts to it." : g.announceOnly && !g.iAmAdmin ? "Only admins can post here and this number is not an admin." : "");
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className="input !w-56" placeholder="Search groups or tags" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input !w-auto" value={only} onChange={(e) => setOnly(e.target.value as typeof only)}><option value="all">All groups</option><option value="on">Posting on</option><option value="off">Posting off</option></select>
        <span className="text-xs text-slate-500">{rows.length} of {q.data.length} · synced {account.groupsSyncedAt ? ago(account.groupsSyncedAt) : "never"}{account.groupsSyncedAt ? ` (${fmt(account.groupsSyncedAt, tz)})` : ""}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {manage && sel.size > 0 && <><button className="btn-secondary" onClick={() => bulk.mutate(true)}>Switch on ({sel.size})</button><button className="btn-secondary" onClick={() => bulk.mutate(false)}>Switch off ({sel.size})</button></>}
          {manage && <button className="btn-secondary" onClick={() => re.mutate()}><RefreshCw className="h-4 w-4" /> Refresh</button>}
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 dark:bg-slate-800/50"><tr>{manage && <th className="th w-8"><input type="checkbox" aria-label="Select all shown" checked={rows.length > 0 && rows.every((g) => sel.has(g.id))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((g) => g.id)) : new Set())} /></th>}<th className="th">Group</th><th className="th">Members</th><th className="th">Tags</th><th className="th text-right">Allow posting</th></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((g) => (
              <tr key={g.id}>
                {manage && <td className="td"><input type="checkbox" aria-label={`Select ${g.name}`} checked={sel.has(g.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(g.id); else n.delete(g.id); setSel(n); }} /></td>}
                <td className="td"><div className="font-medium">{g.name || "(unnamed)"}</div><div className="mt-0.5 flex flex-wrap gap-1"><Badge tone={g.kind === "group" ? "slate" : "violet"}>{KIND_LABEL[g.kind] ?? g.kind}</Badge>{g.iAmAdmin && <Badge tone="blue">admin</Badge>}{g.announceOnly && <Badge tone="amber">admins only</Badge>}</div>{warn(g) && <div className="mt-1 text-xs text-amber-700">{warn(g)}</div>}</td>
                <td className="td">{g.size.toLocaleString()}</td>
                <td className="td">{manage ? <TagEditor tags={g.tags} onSave={(tags) => patch.mutate({ id: g.id, tags })} /> : g.tags.join(", ")}</td>
                <td className="td text-right"><Toggle checked={g.postingEnabled} disabled={!manage} label={`Allow posting to ${g.name}`} onChange={(v) => patch.mutate({ id: g.id, postingEnabled: v })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TagEditor({ tags, onSave }: { tags: string[]; onSave: (t: string[]) => void }) {
  const [v, setV] = useState(tags.join(", "));
  useEffect(() => setV(tags.join(", ")), [tags]);
  return <input className="input !py-1 !text-xs" value={v} placeholder="add tags, separated by commas" onChange={(e) => setV(e.target.value)} onBlur={() => { const t = v.split(",").map((x) => x.trim()).filter(Boolean); if (t.join(",") !== tags.join(",")) onSave(t); }} />;
}
