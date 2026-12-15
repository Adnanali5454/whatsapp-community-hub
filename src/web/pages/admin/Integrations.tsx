import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus, RefreshCw, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorText } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { ago, fmt } from "../../lib/time";
import type { Account } from "../../lib/types";
import { Badge, Empty, ErrorBox, Field, Modal, PageHeader, Spinner, StatusBadge, Tabs, useConfirm, useToast } from "../../lib/ui";

interface ApiKey { id: string; name: string; prefix: string; scopes: string[]; accountIds: string[]; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
interface Hook { id: string; name: string; url: string; events: string[]; active: boolean; lastStatus: string; hasSecret: boolean }
const SCOPE_NOTE: Record<string, string> = { "posts:read": "Read posts and their results", "posts:write": "Create DRAFT posts, cancel and delete", "posts:schedule": "Approve and schedule posts (they WILL be sent)", "groups:read": "Read groups", "accounts:read": "Read numbers", "*": "Everything" };

export default function Integrations() {
  const [tab, setTab] = useState<"keys" | "webhooks" | "docs">("keys");
  return (
    <div>
      <PageHeader title="API and webhooks" subtitle="Connect other systems: create posts from a spreadsheet or your own app, and get told when posts are sent or fail." />
      <Tabs value={tab} onChange={setTab} options={[{ value: "keys", label: "API keys" }, { value: "webhooks", label: "Webhooks" }, { value: "docs", label: "Docs and MCP" }]} />
      {tab === "keys" && <Keys />}
      {tab === "webhooks" && <Webhooks />}
      {tab === "docs" && <Docs />}
    </div>
  );
}

function Secret({ title, label, value, note, onClose }: { title: string; label: string; value: string; note: string; onClose: () => void }) {
  const toast = useToast();
  return (
    <Modal title={title} onClose={onClose} footer={<button className="btn-primary" onClick={onClose}>I saved it</button>}>
      <p className="mb-2 text-sm">{note}</p>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 flex items-center gap-2 rounded-lg bg-slate-100 p-3 font-mono text-sm dark:bg-slate-800"><span className="flex-1 break-all">{value}</span><button className="btn-secondary !px-2" onClick={() => { void navigator.clipboard.writeText(value); toast.success("Copied"); }}><Copy className="h-4 w-4" /></button></div>
    </Modal>
  );
}

function Keys() {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { config } = useAuth();
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["api-keys"], queryFn: () => api.get<{ keys: ApiKey[]; scopes: string[] }>("/api-keys") });
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: async () => (await api.get<{ accounts: Account[] }>("/accounts")).accounts });
  const revoke = useMutation({ mutationFn: (id: string) => api.post(`/api-keys/${id}/revoke`), onSuccess: () => { toast.success("Revoked"); qc.invalidateQueries({ queryKey: ["api-keys"] }); } });
  const [f, setF] = useState<{ name: string; scopes: string[]; accountIds: string[] }>({ name: "", scopes: ["posts:read", "posts:write", "groups:read", "accounts:read"], accountIds: [] });
  const create = useMutation({ mutationFn: () => api.post<{ key: string }>("/api-keys", f), onSuccess: (r) => { setAdding(false); setShown(r.key); qc.invalidateQueries({ queryKey: ["api-keys"] }); setF({ ...f, name: "" }); }, onError: (e) => toast.error(errorText(e)) });
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorBox error={q.error} />;
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><button className="btn-primary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> New API key</button></div>
      {!q.data!.keys.length ? <Empty title="No API keys" text="Create a key to let another system create posts. Keys can be limited to some numbers and to creating drafts only." /> : (
        <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="bg-slate-50 dark:bg-slate-800/50"><tr><th className="th">Name</th><th className="th">Key</th><th className="th">Can</th><th className="th">Numbers</th><th className="th">Last used</th><th className="th" /></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{q.data!.keys.map((k) => (
            <tr key={k.id} className={k.revokedAt ? "opacity-50" : ""}>
              <td className="td font-medium">{k.name}{k.revokedAt && <Badge tone="red" className="ml-2">revoked</Badge>}</td><td className="td font-mono text-xs">{k.prefix}...</td>
              <td className="td"><div className="flex flex-wrap gap-1">{k.scopes.map((s) => <Badge key={s} tone={s === "posts:schedule" || s === "*" ? "amber" : "slate"}>{s}</Badge>)}</div></td>
              <td className="td text-xs text-slate-500">{k.accountIds.length ? k.accountIds.map((id) => accounts.data?.find((a) => a.id === id)?.label ?? "?").join(", ") : "all"}</td>
              <td className="td text-slate-500">{k.lastUsedAt ? `${ago(k.lastUsedAt)}` : "never"}</td>
              <td className="td text-right">{!k.revokedAt && <button className="btn-ghost !p-2 text-red-600" aria-label="Revoke" onClick={async () => { if (await confirm({ title: `Revoke "${k.name}"?`, text: "Systems using it stop working immediately.", confirm: "Revoke", danger: true })) revoke.mutate(k.id); }}><Trash2 className="h-4 w-4" /></button>}</td>
            </tr>))}</tbody></table></div>
      )}
      {adding && (
        <Modal title="New API key" onClose={() => setAdding(false)} footer={<><button className="btn-secondary" onClick={() => setAdding(false)}>Cancel</button><button className="btn-primary" disabled={!f.name.trim() || !f.scopes.length || create.isPending} onClick={() => create.mutate()}>Create key</button></>}>
          <div className="space-y-4">
            <Field label="Name" hint="What it is for, for example Zapier or Website form."><input className="input" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Permissions" hint="Give only what is needed. Creating posts saves drafts; scheduling is a separate permission."><div className="space-y-1">{q.data!.scopes.map((s) => <label key={s} className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={f.scopes.includes(s)} onChange={(e) => setF({ ...f, scopes: e.target.checked ? [...f.scopes, s] : f.scopes.filter((x) => x !== s) })} /><span><code>{s}</code> <span className="text-slate-500">{SCOPE_NOTE[s]}</span></span></label>)}</div></Field>
            <Field label="Numbers" hint="Leave all unticked to allow every number."><div className="space-y-1">{(accounts.data ?? []).map((a) => <label key={a.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.accountIds.includes(a.id)} onChange={(e) => setF({ ...f, accountIds: e.target.checked ? [...f.accountIds, a.id] : f.accountIds.filter((x) => x !== a.id) })} /> {a.label} <StatusBadge status={a.status} /></label>)}</div></Field>
          </div>
        </Modal>
      )}
      {shown && <Secret title="Your API key" label="Key" value={shown} note="Copy it now. It is shown only once and cannot be looked up later; if lost, make a new key." onClose={() => setShown(null)} />}
      <span className="hidden">{config.appName}</span>
    </div>
  );
}

function Webhooks() {
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { config } = useAuth();
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [view, setView] = useState<Hook | null>(null);
  const q = useQuery({ queryKey: ["webhooks"], queryFn: () => api.get<{ webhooks: Hook[]; events: string[] }>("/webhooks") });
  const [f, setF] = useState({ name: "", url: "", events: ["*"] as string[] });
  const refresh = () => qc.invalidateQueries({ queryKey: ["webhooks"] });
  const create = useMutation({ mutationFn: () => api.post<{ secret: string }>("/webhooks", f), onSuccess: (r) => { setAdding(false); setSecret(r.secret); setF({ name: "", url: "", events: ["*"] }); refresh(); }, onError: (e) => toast.error(errorText(e)) });
  const toggle = useMutation({ mutationFn: (h: Hook) => api.patch(`/webhooks/${h.id}`, { active: !h.active }), onSuccess: refresh });
  const del = useMutation({ mutationFn: (id: string) => api.del(`/webhooks/${id}`), onSuccess: refresh });
  const test = useMutation({ mutationFn: (id: string) => api.post(`/webhooks/${id}/test`), onSuccess: () => toast.success("Test queued. It is sent within a few seconds."), onError: (e) => toast.error(errorText(e)) });
  if (q.isLoading) return <Spinner />;
  if (q.isError) return <ErrorBox error={q.error} />;
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><button className="btn-primary" onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> New webhook</button></div>
      {!q.data!.webhooks.length ? <Empty title="No webhooks" text="A webhook sends a message to your server whenever something happens, such as a post being sent or failing." /> : (
        <div className="space-y-3">{q.data!.webhooks.map((h) => (
          <div key={h.id} className="card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><div className="font-medium">{h.name} {!h.active && <Badge tone="amber">off</Badge>}</div><div className="truncate font-mono text-xs text-slate-500">{h.url}</div></div>
              <div className="flex gap-1"><button className="btn-secondary" onClick={() => test.mutate(h.id)}><Send className="h-4 w-4" /> Test</button><button className="btn-secondary" onClick={() => setView(h)}>Deliveries</button><button className="btn-secondary" onClick={() => toggle.mutate(h)}>{h.active ? "Switch off" : "Switch on"}</button><button className="btn-ghost !p-2 text-red-600" aria-label="Delete" onClick={async () => { if (await confirm({ title: `Delete "${h.name}"?`, confirm: "Delete", danger: true })) del.mutate(h.id); }}><Trash2 className="h-4 w-4" /></button></div></div>
            <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">{h.events.map((e) => <Badge key={e}>{e === "*" ? "all events" : e}</Badge>)}{h.lastStatus && <span className="ml-2 text-slate-500">{h.lastStatus}</span>}</div>
          </div>))}</div>
      )}
      {adding && (
        <Modal title="New webhook" onClose={() => setAdding(false)} footer={<><button className="btn-secondary" onClick={() => setAdding(false)}>Cancel</button><button className="btn-primary" disabled={!f.name.trim() || !f.url.trim() || create.isPending} onClick={() => create.mutate()}>Create</button></>}>
          <div className="space-y-4">
            <Field label="Name"><input className="input" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Address" hint="Where to send events. Must be a public https address unless private addresses are allowed in Settings."><input className="input" placeholder="https://example.com/hooks/community-hub" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} /></Field>
            <Field label="Events"><div className="max-h-48 space-y-1 overflow-y-auto"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.events.includes("*")} onChange={(e) => setF({ ...f, events: e.target.checked ? ["*"] : [] })} /> All events</label>{!f.events.includes("*") && q.data!.events.map((ev) => <label key={ev} className="flex items-center gap-2 pl-5 text-sm"><input type="checkbox" checked={f.events.includes(ev)} onChange={(e) => setF({ ...f, events: e.target.checked ? [...f.events, ev] : f.events.filter((x) => x !== ev) })} /> {ev}</label>)}</div></Field>
          </div>
        </Modal>
      )}
      {secret && <Secret title="Signing secret" label="Secret" value={secret} note="Each delivery carries an X-Hub-Signature header: sha256= plus the HMAC-SHA256 of the raw body using this secret. Verify it before trusting a request. It is shown only once." onClose={() => setSecret(null)} />}
      {view && <Deliveries hook={view} tz={config.timezone} onClose={() => setView(null)} />}
    </div>
  );
}

function Deliveries({ hook, tz, onClose }: { hook: Hook; tz: string; onClose: () => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ["deliveries", hook.id], queryFn: async () => (await api.get<{ deliveries: Array<{ id: number; event: string; status: string; attempts: number; lastCode: number | null; lastError: string; createdAt: string }> }>(`/webhooks/${hook.id}/deliveries`)).deliveries, refetchInterval: 5000 });
  const retry = useMutation({ mutationFn: (id: number) => api.post(`/webhooks/deliveries/${id}/retry`), onSuccess: () => { toast.success("Queued again"); void q.refetch(); }, onError: (e) => toast.error(errorText(e)) });
  return (
    <Modal wide title={`Deliveries: ${hook.name}`} onClose={onClose} footer={<button className="btn-secondary" onClick={onClose}>Close</button>}>
      {q.isLoading ? <Spinner /> : !q.data?.length ? <p className="text-sm text-slate-500">Nothing delivered yet.</p> : (
        <table className="w-full text-sm"><thead><tr><th className="th">When</th><th className="th">Event</th><th className="th">Status</th><th className="th">Tries</th><th className="th" /></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{q.data.map((d) => <tr key={d.id}><td className="td whitespace-nowrap">{fmt(d.createdAt, tz)}</td><td className="td">{d.event}</td><td className="td"><Badge tone={d.status === "delivered" ? "green" : d.status === "failed" ? "red" : "amber"}>{d.status}</Badge>{d.lastError && <div className="text-xs text-red-600">{d.lastError}</div>}</td><td className="td">{d.attempts}{d.lastCode ? ` (${d.lastCode})` : ""}</td><td className="td">{d.status === "failed" && <button className="btn-ghost !p-1.5" aria-label="Retry" onClick={() => retry.mutate(d.id)}><RefreshCw className="h-4 w-4" /></button>}</td></tr>)}</tbody></table>
      )}
    </Modal>
  );
}

function Docs() {
  const origin = window.location.origin;
  const curl = `curl -X POST ${origin}/api/v1/posts \\\n  -H "Authorization: Bearer ch_YOUR_KEY" -H "Content-Type: application/json" \\\n  -d '{"account":"NUMBER_ID","group":"GROUP_ID","body":"Hello!","sendAt":"2026-11-02T10:00:00+05:30"}'`;
  const mcp = JSON.stringify({ mcpServers: { "community-hub": { command: "node", args: ["dist/mcp/index.js"], env: { HUB_URL: origin, HUB_API_KEY: "ch_YOUR_KEY" } } } }, null, 2);
  const events = `{ "event": "post.sent", "at": "2026-11-02T04:30:02.000Z", "data": { "post": "...", "account": "...", "group": "...", "groupName": "Announcements", "messageId": "..." } }`;
  const Block = ({ title, text }: { title: string; text: string }) => <div><div className="mb-1 text-sm font-medium">{title}</div><pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">{text}</pre></div>;
  return (
    <div className="space-y-4 text-sm">
      <div className="card space-y-4 p-4">
        <p>The public API lives at <code>{origin}/api/v1</code>. The full description (OpenAI-style spec) is at <a className="text-brand-600 underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">/api/v1/openapi.json</a>.</p>
        <Block title="Create a draft post" text={curl} />
        <p>Posts created with the API are <b>drafts</b> unless the key has the <code>posts:schedule</code> permission and the request says <code>"schedule": true</code>. Approve a draft in the calendar, or with <code>POST /api/v1/posts/ID/schedule</code>.</p>
      </div>
      <div className="card space-y-4 p-4">
        <div className="font-medium">MCP server for AI assistants</div>
        <p>Lets an assistant such as Claude list numbers and groups and write draft posts. It cannot publish unless its key has the <code>posts:schedule</code> permission. Build once with <code>npm run build</code>, then add this to the assistant's MCP settings:</p>
        <Block title="MCP configuration" text={mcp} />
      </div>
      <div className="card space-y-4 p-4">
        <div className="font-medium">Webhook payload</div>
        <Block title="Example body (post.sent)" text={events} />
        <p>Events: post.sent, post.failed, post.missed, post.delivered, post.read, account.connected, account.disconnected, account.logged_out, account.paused, group.synced. Failed deliveries are retried with a growing wait; see the Deliveries list of a webhook.</p>
      </div>
    </div>
  );
}
