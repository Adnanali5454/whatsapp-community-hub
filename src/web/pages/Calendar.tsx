import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { CalendarPlus, ChevronLeft, ChevronRight, ListPlus, Sparkles, Trash2, Upload } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { useAuth } from "../lib/auth";
import { addDaysYmd, fmt, fromInput, planSlots, toInput, zonedParts, zonedToUtc } from "../lib/time";
import type { Account, Group, Post, PostKind, PostStatus, Template } from "../lib/types";
import { Badge, Drawer, Empty, Field, FilePick, PageHeader, Spinner, STATUS_TONE, StatusBadge, Tabs, useConfirm, useToast } from "../lib/ui";

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const CHIP: Record<string, string> = {
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300", scheduled: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200", sending: "bg-amber-100 text-amber-800",
  sent: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200", failed: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200", missed: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200", cancelled: "bg-slate-100 text-slate-400 line-through dark:bg-slate-800",
};
const EDITABLE: PostStatus[] = ["draft", "scheduled", "failed", "missed", "cancelled"];
const KIND_ICON: Record<string, string> = { text: "", image: "[image] ", video: "[video] ", document: "[file] ", poll: "[poll] " };

/** Minimal CSV reader: quotes, commas, tabs and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === "," || c === "\t") { cur.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; cur.push(cell); rows.push(cur); cur = []; cell = ""; }
    else cell += c;
  }
  if (cell || cur.length) { cur.push(cell); rows.push(cur); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

export default function CalendarPage() {
  const { config, can } = useAuth();
  const tz = config.timezone;
  const qc = useQueryClient();
  const toast = useToast();
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: async () => (await api.get<{ accounts: Account[] }>("/accounts")).accounts });
  const usable = (accounts.data ?? []).filter((a) => a.status === "connected" || a.groups);
  const [accSel, setAccSel] = useState("");
  const acc = accounts.data?.find((a) => a.id === accSel) ?? usable[0] ?? accounts.data?.[0];
  const canPost = can("editor") && !!acc && acc.access !== "view";
  const [view, setView] = useState<"month" | "queue">("month");
  const todayYmd = zonedParts(new Date(), tz).ymd;
  const [cursor, setCursor] = useState(() => todayYmd.slice(0, 7) + "-01");
  const [dayOpen, setDayOpen] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ post?: Post; at?: Date } | null>(null);
  const [planner, setPlanner] = useState<"repeat" | "ai" | "import" | null>(null);

  const first = zonedToUtc(cursor, "00:00", tz);
  const gridStartYmd = (() => { const wd = (new Date(`${cursor}T00:00:00Z`).getUTCDay() + 6) % 7; return addDaysYmd(cursor, -wd); })();
  const gridStart = zonedToUtc(gridStartYmd, "00:00", tz);
  const gridEnd = zonedToUtc(addDaysYmd(gridStartYmd, 42), "00:00", tz);
  void first;
  const groups = useQuery({ queryKey: ["groups", acc?.id], enabled: !!acc, queryFn: async () => (await api.get<{ groups: Group[] }>(`/accounts/${acc!.id}/groups`)).groups });
  const posts = useQuery({
    queryKey: ["posts", acc?.id, view === "month" ? gridStartYmd : "queue"], enabled: !!acc, refetchInterval: 15_000,
    queryFn: async () => (await api.get<{ posts: Post[] }>(view === "month" ? `/posts?account=${acc!.id}&from=${encodeURIComponent(gridStart.toISOString())}&to=${encodeURIComponent(gridEnd.toISOString())}&limit=2000` : `/posts?account=${acc!.id}&limit=1000`)).posts,
  });
  const enabled = (groups.data ?? []).filter((g) => g.postingEnabled);
  const refresh = () => qc.invalidateQueries({ queryKey: ["posts"] });
  const move = useMutation({ mutationFn: (v: { id: string; at: Date }) => api.post(`/posts/${v.id}/move`, { sendAt: v.at.toISOString() }), onSuccess: () => { toast.success("Moved"); refresh(); }, onError: (e) => toast.error(errorText(e)) });

  const byDay = useMemo(() => {
    const m = new Map<string, Post[]>();
    for (const p of posts.data ?? []) if (p.sendAt) { const k = zonedParts(new Date(p.sendAt), tz).ymd; m.set(k, [...(m.get(k) ?? []), p]); }
    for (const l of m.values()) l.sort((a, b) => (a.sendAt ?? "").localeCompare(b.sendAt ?? ""));
    return m;
  }, [posts.data, tz]);

  if (accounts.isLoading) return <Spinner />;
  if (!acc) return <Empty title="Link a number first" text="The calendar shows the posts of a WhatsApp number. Add and link one, then come back." action={<Link className="btn-primary" to="/numbers">Go to numbers</Link>} />;

  const cells = Array.from({ length: 42 }, (_x, i) => addDaysYmd(gridStartYmd, i));
  const monthLabel = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${cursor}T00:00:00Z`));
  const shift = (n: number) => { const d = new Date(`${cursor}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); setCursor(d.toISOString().slice(0, 7) + "-01"); };
  const newAt = (ymd?: string) => { const base = ymd ? zonedToUtc(ymd, "10:00", tz) : new Date(Math.ceil((Date.now() + 3_600_000) / 3_600_000) * 3_600_000); return base; };
  const dropOn = (ymd: string, id: string) => {
    const p = (posts.data ?? []).find((x) => x.id === id);
    if (!p?.sendAt || !EDITABLE.includes(p.status)) return;
    move.mutate({ id, at: zonedToUtc(ymd, zonedParts(new Date(p.sendAt), tz).hhmm, tz) });
  };

  return (
    <div>
      <PageHeader title="Posting calendar" subtitle={`Everything planned for ${acc.label}. Times are in ${tz}. Scheduling a post is your approval: it is sent at that time, not before.`} actions={
        <>
          {(accounts.data?.length ?? 0) > 1 && <select className="input !w-auto" value={acc.id} onChange={(e) => setAccSel(e.target.value)} aria-label="Number">{accounts.data!.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>}
          {canPost && <button className="btn-primary" onClick={() => setEditor({ at: newAt() })} disabled={!enabled.length}><CalendarPlus className="h-4 w-4" /> New post</button>}
          {canPost && <button className="btn-secondary" onClick={() => setPlanner("repeat")} disabled={!enabled.length}><ListPlus className="h-4 w-4" /> Plan many</button>}
          {canPost && <button className="btn-secondary" onClick={() => setPlanner("ai")} disabled={!enabled.length}><Sparkles className="h-4 w-4" /> AI plan</button>}
          {canPost && <button className="btn-secondary" onClick={() => setPlanner("import")} disabled={!enabled.length}><Upload className="h-4 w-4" /> Import</button>}
        </>} />
      {acc.status !== "connected" && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">This number is {acc.status.replace("_", " ")}. Posts can be planned, but nothing is sent until it is connected. <Link className="underline" to="/numbers">Open numbers</Link></div>}
      {acc.paused && <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">This number is paused: {acc.pausedReason || "nothing is sent."} <Link className="underline" to="/numbers">Open numbers</Link></div>}
      {!enabled.length && groups.data && <div className="mb-4 rounded-lg border border-slate-300 bg-slate-100 p-3 text-sm dark:border-slate-700 dark:bg-slate-800">No group has posting switched on yet. <Link className="underline" to="/numbers">Switch on the groups you want to post to.</Link></div>}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs value={view} onChange={setView} options={[{ value: "month", label: "Month" }, { value: "queue", label: "Queue" }]} />
        {view === "month" && (
          <div className="mb-4 flex items-center gap-1">
            <button className="btn-secondary !px-2" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft className="h-4 w-4" /></button>
            <div className="min-w-40 text-center font-medium">{monthLabel}</div>
            <button className="btn-secondary !px-2" onClick={() => shift(1)} aria-label="Next month"><ChevronRight className="h-4 w-4" /></button>
            <button className="btn-secondary" onClick={() => setCursor(todayYmd.slice(0, 7) + "-01")}>Today</button>
          </div>
        )}
      </div>

      {view === "month" ? (
        <>
          <div className="overflow-x-auto">
            <div className="grid min-w-[44rem] grid-cols-7 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 text-xs dark:border-slate-800 dark:bg-slate-800">
              {WEEK.map((w) => <div key={w} className="bg-slate-50 px-2 py-1.5 font-medium text-slate-500 dark:bg-slate-900">{w}</div>)}
              {cells.map((ymd) => {
                const list = byDay.get(ymd) ?? [];
                const other = ymd.slice(0, 7) !== cursor.slice(0, 7);
                return (
                  <div key={ymd} onClick={() => setDayOpen(ymd)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (id) dropOn(ymd, id); }}
                    className={clsx("min-h-28 cursor-pointer bg-white p-1.5 hover:bg-slate-50 dark:bg-slate-950 dark:hover:bg-slate-900", other && "opacity-50", ymd === todayYmd && "ring-2 ring-inset ring-brand-500")}>
                    <div className="mb-1 text-right text-slate-500">{Number(ymd.slice(8))}</div>
                    <div className="space-y-0.5">
                      {list.slice(0, 3).map((p) => (
                        <div key={p.id} draggable={EDITABLE.includes(p.status)} onDragStart={(e) => e.dataTransfer.setData("text/plain", p.id)} onClick={(e) => { e.stopPropagation(); setEditor({ post: p }); }} title={`${p.groupName}: ${p.body}`}
                          className={clsx("truncate rounded px-1 py-0.5", CHIP[p.status])}>{zonedParts(new Date(p.sendAt!), tz).hhmm} {p.groupName}</div>
                      ))}
                      {list.length > 3 && <div className="text-slate-500">+{list.length - 3} more</div>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-2 text-xs">{(["draft", "scheduled", "sent", "failed", "missed", "cancelled"] as const).map((s) => <span key={s} className={clsx("rounded px-1.5 py-0.5", CHIP[s])}>{s}</span>)}<span className="text-slate-500">Click a day to see it, click a post to edit, drag a post to another day to move it.</span></div>
        </>
      ) : (
        <Queue posts={posts.data ?? []} tz={tz} canPost={canPost} onEdit={(p) => setEditor({ post: p })} refresh={refresh} loading={posts.isLoading} />
      )}

      {dayOpen && <DayDrawer ymd={dayOpen} tz={tz} posts={byDay.get(dayOpen) ?? []} canPost={canPost && enabled.length > 0} onClose={() => setDayOpen(null)} onEdit={(p) => { setDayOpen(null); setEditor({ post: p }); }} onAdd={() => { const at = newAt(dayOpen); setDayOpen(null); setEditor({ at }); }} refresh={refresh} />}
      {editor && <EditorDrawer account={acc} groups={enabled} allGroups={groups.data ?? []} tz={tz} post={editor.post} at={editor.at} canPost={canPost} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); refresh(); }} />}
      {planner && <PlannerDrawer mode={planner} setMode={setPlanner} account={acc} groups={enabled} tz={tz} onClose={() => setPlanner(null)} onDone={() => { setPlanner(null); refresh(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- queue (list with bulk actions)

function Queue({ posts, tz, canPost, onEdit, refresh, loading }: { posts: Post[]; tz: string; canPost: boolean; onEdit: (p: Post) => void; refresh: () => void; loading: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [status, setStatus] = useState<string>("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Set<string>>(new Set());
  const rows = posts.filter((p) => (!status || p.status === status) && (!q || p.body.toLowerCase().includes(q.toLowerCase()) || p.groupName.toLowerCase().includes(q.toLowerCase()))).sort((a, b) => (a.sendAt ?? "").localeCompare(b.sendAt ?? ""));
  const bulk = useMutation({
    mutationFn: (v: { action: "schedule" | "cancel" | "delete" | "shift"; minutes?: number }) => api.post<Record<string, any>>("/posts/bulk", { ids: [...sel], ...v }),
    onSuccess: (r, v) => {
      const n = r.scheduled ?? r.cancelled ?? r.deleted ?? r.moved ?? 0;
      toast.success(`${n} posts ${v.action === "shift" ? "moved" : v.action === "schedule" ? "scheduled" : v.action === "cancel" ? "cancelled" : "deleted"}`);
      if (r.skipped?.length) toast.error(`${r.skipped.length} could not be scheduled: ${r.skipped[0].reason}`);
      setSel(new Set()); refresh();
    },
    onError: (e) => toast.error(errorText(e)),
  });
  const counts = posts.reduce<Record<string, number>>((m, p) => ({ ...m, [p.status]: (m[p.status] ?? 0) + 1 }), {});
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">All statuses ({posts.length})</option>{Object.keys(STATUS_TONE).filter((s) => counts[s]).map((s) => <option key={s} value={s}>{s} ({counts[s]})</option>)}</select>
        <input className="input !w-56" placeholder="Search text or group" value={q} onChange={(e) => setQ(e.target.value)} />
        {canPost && sel.size > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2"><span className="text-sm text-slate-500">{sel.size} selected</span>
            <button className="btn-secondary" onClick={() => bulk.mutate({ action: "schedule" })}>Schedule</button>
            <button className="btn-secondary" onClick={() => bulk.mutate({ action: "shift", minutes: 1440 })}>+1 day</button>
            <button className="btn-secondary" onClick={() => bulk.mutate({ action: "shift", minutes: -1440 })}>-1 day</button>
            <button className="btn-secondary" onClick={() => bulk.mutate({ action: "cancel" })}>Cancel</button>
            <button className="btn-danger" onClick={async () => { if (await confirm({ title: `Delete ${sel.size} posts?`, text: "This cannot be undone.", confirm: "Delete", danger: true })) bulk.mutate({ action: "delete" }); }}>Delete</button>
          </div>)}
      </div>
      {loading ? <Spinner /> : !rows.length ? <Empty title="No posts" text="Nothing matches. Create a post or plan many at once." /> : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50"><tr>{canPost && <th className="th w-8"><input type="checkbox" aria-label="Select all" checked={rows.every((r) => sel.has(r.id))} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>}<th className="th">When</th><th className="th">Group</th><th className="th">Post</th><th className="th">Status</th><th className="th">Result</th></tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-900">
                  {canPost && <td className="td"><input type="checkbox" aria-label="Select" checked={sel.has(p.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(p.id); else n.delete(p.id); setSel(n); }} /></td>}
                  <td className="td whitespace-nowrap">{fmt(p.sendAt, tz)}</td>
                  <td className="td">{p.groupName}</td>
                  <td className="td max-w-md"><button className="block max-w-md truncate text-left hover:underline" onClick={() => onEdit(p)}>{KIND_ICON[p.kind]}{p.body || "(no text)"}</button>{p.aiDrafted && <Badge tone="violet">AI</Badge>}</td>
                  <td className="td"><StatusBadge status={p.status} />{p.error && <div className="mt-0.5 max-w-xs text-xs text-red-600">{p.error}</div>}</td>
                  <td className="td text-xs text-slate-500">{p.status === "sent" ? <>{p.delivery}{(p.reactions > 0 || p.replies > 0) && <div>{p.reactions} reactions, {p.replies} replies</div>}</> : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- day drawer

function DayDrawer({ ymd, tz, posts, canPost, onClose, onEdit, onAdd, refresh }: { ymd: string; tz: string; posts: Post[]; canPost: boolean; onClose: () => void; onEdit: (p: Post) => void; onAdd: () => void; refresh: () => void }) {
  const toast = useToast();
  const act = useMutation({ mutationFn: (v: { id: string; what: "cancel" | "del" | "schedule" }) => (v.what === "del" ? api.del(`/posts/${v.id}`) : api.post(`/posts/${v.id}/${v.what}`)), onSuccess: refresh, onError: (e) => toast.error(errorText(e)) });
  return (
    <Drawer title={new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${ymd}T00:00:00Z`))} onClose={onClose} footer={canPost ? <button className="btn-primary" onClick={onAdd}><CalendarPlus className="h-4 w-4" /> Add a post this day</button> : undefined}>
      <ul className="divide-y divide-slate-100 dark:divide-slate-800">
        {posts.map((p) => (
          <li key={p.id} className="space-y-1 py-3 text-sm">
            <div className="flex items-center justify-between gap-2"><button className="text-left font-medium hover:underline" onClick={() => onEdit(p)}>{zonedParts(new Date(p.sendAt!), tz).hhmm} · {p.groupName}</button><StatusBadge status={p.status} /></div>
            <div className="line-clamp-3 text-slate-600 dark:text-slate-300">{KIND_ICON[p.kind]}{p.body}</div>
            {p.error && <div className="text-xs text-red-600">{p.error}</div>}
            {p.status === "sent" && p.delivery && <div className="text-xs text-slate-500">WhatsApp: {p.delivery}</div>}
            {canPost && (
              <div className="flex gap-2 pt-1">
                {p.status === "draft" && <button className="btn-secondary !py-1" onClick={() => act.mutate({ id: p.id, what: "schedule" })}>Schedule</button>}
                {(p.status === "draft" || p.status === "scheduled") && <button className="btn-secondary !py-1" onClick={() => act.mutate({ id: p.id, what: "cancel" })}>Cancel</button>}
                {p.status !== "sending" && <button className="btn-ghost !p-1.5 text-slate-500 hover:text-red-600" aria-label="Delete post" onClick={() => act.mutate({ id: p.id, what: "del" })}><Trash2 className="h-4 w-4" /></button>}
              </div>)}
          </li>
        ))}
        {!posts.length && <li className="py-4 text-sm text-slate-500">Nothing planned for this day.</li>}
      </ul>
    </Drawer>
  );
}

// ---------------------------------------------------------------- content fields (shared by the editor and the planner)

export interface Content { kind: PostKind; body: string; pollOptions: string; pollMulti: boolean; mediaId: string | null; mediaName: string }
export const emptyContent = (): Content => ({ kind: "text", body: "", pollOptions: "", pollMulti: false, mediaId: null, mediaName: "" });

export function ContentFields({ value, onChange, disabled }: { value: Content; onChange: (c: Content) => void; disabled?: boolean }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const tpl = useQuery({ queryKey: ["templates"], queryFn: async () => (await api.get<{ templates: Template[] }>("/templates")).templates, retry: false });
  const ai = useQuery({ queryKey: ["ai-status"], queryFn: () => api.get<{ enabled: boolean }>("/ai/status"), retry: false });
  const [vars, setVars] = useState<string[]>([]);
  const upload = async (f: File | null) => {
    if (!f) { onChange({ ...value, mediaId: null, mediaName: "" }); return; }
    setBusy(true);
    try {
      const r = await api.upload<{ media: { id: string; filename: string; mime: string } }>("/media", f);
      const kind: PostKind = r.media.mime.startsWith("image/") ? "image" : r.media.mime.startsWith("video/") ? "video" : "document";
      onChange({ ...value, kind, mediaId: r.media.id, mediaName: r.media.filename });
    } catch (e) { toast.error(errorText(e)); } finally { setBusy(false); }
  };
  const variations = useMutation({ mutationFn: () => api.post<{ variations: string[] }>("/ai/variations", { text: value.body, count: 3 }), onSuccess: (r) => setVars(r.variations), onError: (e) => toast.error(errorText(e)) });
  const isMedia = value.kind === "image" || value.kind === "video" || value.kind === "document";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tabs value={value.kind === "poll" ? "poll" : isMedia ? "media" : "text"} onChange={(k) => onChange({ ...value, kind: k === "poll" ? "poll" : k === "media" ? (value.mediaId ? value.kind : "image") : "text" })} options={[{ value: "text", label: "Message" }, { value: "media", label: "Image, video or file" }, { value: "poll", label: "Poll" }]} />
        {!!tpl.data?.length && (
          <select className="input mb-4 !w-auto" value="" aria-label="Start from a template" disabled={disabled} onChange={(e) => { const t = tpl.data!.find((x) => x.id === e.target.value); if (t) onChange({ ...value, kind: t.kind, body: t.body, pollOptions: t.pollOptions.join("\n"), mediaId: t.mediaId, mediaName: t.mediaId ? "(from template)" : "" }); }}>
            <option value="">Start from a template...</option>{tpl.data.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>)}
      </div>
      <Field label={value.kind === "poll" ? "Poll question" : isMedia ? "Caption" : "Message"} hint={`${value.body.length}/${value.kind === "poll" ? 250 : isMedia ? 1000 : 4000} · You can use {{group}}, {{date}}, {{weekday}}, {{month}} and {{time}}; they are filled in for each group when the post is sent.`}>
        <textarea className="input min-h-36" value={value.body} disabled={disabled} maxLength={value.kind === "poll" ? 250 : 4000} onChange={(e) => onChange({ ...value, body: e.target.value })} />
      </Field>
      {ai.data?.enabled && value.kind === "text" && value.body.trim().length > 4 && !disabled && (
        <div><button type="button" className="btn-secondary" onClick={() => variations.mutate()} disabled={variations.isPending}><Sparkles className="h-4 w-4" /> {variations.isPending ? "Writing..." : "Rewrite in other words"}</button>
          {vars.length > 0 && <ul className="mt-2 space-y-2">{vars.map((v, i) => <li key={i} className="rounded-lg border border-slate-200 p-2 text-sm dark:border-slate-700"><div className="whitespace-pre-wrap">{v}</div><button type="button" className="mt-1 text-xs text-brand-600 underline" onClick={() => { onChange({ ...value, body: v }); setVars([]); }}>Use this</button></li>)}</ul>}</div>
      )}
      {isMedia && <Field label="File" hint="JPG, PNG, WebP, MP4 or PDF. The size limit is set by your administrator."><FilePick accept="image/jpeg,image/png,image/webp,video/mp4,application/pdf" onFile={upload} label={busy ? "Uploading..." : "Choose a file"} />{value.mediaName && <p className="hint">Attached: {value.mediaName}</p>}</Field>}
      {value.kind === "poll" && <>
        <Field label="Options" hint="One per line, 2 to 12."><textarea className="input min-h-24" value={value.pollOptions} disabled={disabled} onChange={(e) => onChange({ ...value, pollOptions: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value.pollMulti} onChange={(e) => onChange({ ...value, pollMulti: e.target.checked })} /> Members can pick several answers</label>
      </>}
    </div>
  );
}

export const contentPayload = (c: Content) => ({ kind: c.kind, body: c.body, mediaId: c.kind === "text" || c.kind === "poll" ? null : c.mediaId, pollOptions: c.kind === "poll" ? c.pollOptions.split("\n").map((x) => x.trim()).filter(Boolean) : undefined, pollMulti: c.kind === "poll" ? c.pollMulti : undefined });

// ---------------------------------------------------------------- editor

function EditorDrawer({ account, groups, allGroups, tz, post, at, canPost, onClose, onSaved }: { account: Account; groups: Group[]; allGroups: Group[]; tz: string; post?: Post; at?: Date; canPost: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [sel, setSel] = useState<string[]>(post ? [post.groupId] : groups.length === 1 ? [groups[0].id] : []);
  const [when, setWhen] = useState(toInput(post?.sendAt ?? at ?? new Date(), tz));
  const [c, setC] = useState<Content>(post ? { kind: post.kind, body: post.body, pollOptions: post.pollOptions.join("\n"), pollMulti: post.pollMulti, mediaId: post.mediaId, mediaName: post.mediaId ? "(attached)" : "" } : emptyContent());
  const locked = !!post && !EDITABLE.includes(post.status);
  const events = useQuery({ queryKey: ["post-events", post?.id], enabled: !!post, queryFn: async () => (await api.get<{ events: Array<{ id: number; at: string; event: string; detail: string }> }>(`/posts/${post!.id}/events`)).events });
  const save = useMutation({
    mutationFn: (schedule: boolean) => post
      ? api.patch(`/posts/${post.id}`, { ...contentPayload(c), groupId: sel[0], sendAt: fromInput(when, tz).toISOString(), schedule })
      : api.post("/posts", { accountId: account.id, groupIds: sel, sendAt: fromInput(when, tz).toISOString(), schedule, ...contentPayload(c) }),
    onSuccess: (_r, schedule) => { toast.success(schedule ? "Scheduled" : "Draft saved"); onSaved(); },
    onError: (e) => toast.error(errorText(e)),
  });
  const name = (id: string) => allGroups.find((g) => g.id === id)?.name ?? "";
  return (
    <Drawer wide title={post ? "Edit post" : "New post"} onClose={onClose} footer={canPost && !locked ? <><button className="btn-primary" onClick={() => save.mutate(true)} disabled={save.isPending || !sel.length}>Schedule</button><button className="btn-secondary" onClick={() => save.mutate(false)} disabled={save.isPending || !sel.length}>Save draft</button>{post && <StatusBadge status={post.status} />}</> : undefined}>
      {locked ? (
        <div className="space-y-3 text-sm"><p>This post is <b>{post!.status}</b> and can no longer be edited.</p><div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800"><div className="mb-1 text-xs text-slate-500">{name(post!.groupId)} · {fmt(post!.sendAt, tz)}</div><div className="whitespace-pre-wrap">{post!.body}</div></div>{post!.delivery && <p>WhatsApp: {post!.delivery}</p>}{post!.status === "sent" && <p>Delivered to {post!.deliveredCount ?? 0} members, read by {post!.readCount ?? 0}.</p>}{(post!.reactions > 0 || post!.replies > 0) && <p>{post!.reactions} reactions, {post!.replies} replies</p>}{Object.keys(post!.pollVotes ?? {}).length > 0 && <p>Poll votes: {Object.entries(post!.pollVotes).map(([k, v]) => `${k} ${v}`).join(", ")}</p>}</div>
      ) : (
        <div className="space-y-4">
          {post?.error && <div className="rounded-lg border border-red-200 bg-red-50 p-2 text-sm text-red-800">{post.error}</div>}
          <Field label={post ? "Group" : "Groups"} hint={post ? undefined : "A copy goes to each group you tick."}>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
              {groups.map((g) => <label key={g.id} className="flex items-center gap-2 text-sm"><input type={post ? "radio" : "checkbox"} checked={sel.includes(g.id)} onChange={(e) => setSel(post ? [g.id] : e.target.checked ? [...sel, g.id] : sel.filter((x) => x !== g.id))} /> {g.name} <span className="text-xs text-slate-400">{g.size}</span></label>)}
            </div>
          </Field>
          <Field label={`Send at (${tz})`}><input type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>
          <ContentFields value={c} onChange={setC} />
        </div>
      )}
      {post && !!events.data?.length && (
        <div className="mt-6"><div className="mb-1 text-sm font-medium">History</div><ul className="space-y-0.5 text-xs text-slate-500">{events.data.map((e) => <li key={e.id}>{fmt(e.at, tz, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })} · {e.event}{e.detail ? ` · ${e.detail}` : ""}</li>)}</ul></div>
      )}
    </Drawer>
  );
}

// ---------------------------------------------------------------- planner (repeat, AI plan, import)

function PlannerDrawer({ mode, setMode, account, groups, tz, onClose, onDone }: { mode: "repeat" | "ai" | "import"; setMode: (m: "repeat" | "ai" | "import") => void; account: Account; groups: Group[]; tz: string; onClose: () => void; onDone: () => void }) {
  return (
    <Drawer wide title="Plan posts" onClose={onClose}>
      <Tabs value={mode} onChange={setMode} options={[{ value: "repeat", label: "Repeat" }, { value: "ai", label: "AI plan" }, { value: "import", label: "Import sheet" }]} />
      {mode === "repeat" && <RepeatPlan account={account} groups={groups} tz={tz} onDone={onDone} />}
      {mode === "ai" && <AiPlan account={account} groups={groups} tz={tz} onDone={onDone} />}
      {mode === "import" && <ImportSheet account={account} tz={tz} onDone={onDone} />}
    </Drawer>
  );
}

function useSlotControls(tz: string) {
  const [start, setStart] = useState(addDaysYmd(zonedParts(new Date(), tz).ymd, 1));
  const [days, setDays] = useState(30);
  const [weekdays, setWeekdays] = useState<boolean[]>([true, true, true, true, true, true, true]);
  const [t1, setT1] = useState("10:00");
  const [t2, setT2] = useState("");
  const rule = { start, days, weekdays, times: [t1, t2].filter(Boolean) };
  const slots = useMemo(() => planSlots(rule, tz), [start, days, weekdays, t1, t2, tz]);
  const ui = (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="First day"><input type="date" className="input" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label={`Times each day (${tz})`} hint="One or two posts a day"><div className="flex gap-2"><input type="time" className="input" value={t1} onChange={(e) => setT1(e.target.value)} /><input type="time" className="input" value={t2} onChange={(e) => setT2(e.target.value)} /></div></Field>
      </div>
      <Field label="For how many days"><div className="flex flex-wrap items-center gap-1">{[7, 30, 50, 90].map((n) => <button key={n} type="button" className={days === n ? "btn-primary !px-3" : "btn-secondary !px-3"} onClick={() => setDays(n)}>{n}</button>)}<input type="number" min={1} max={365} className="input !w-24" aria-label="Number of days" value={days} onChange={(e) => setDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))} /><span className="text-sm text-slate-500">days</span></div></Field>
      <Field label="Days of the week"><div className="flex flex-wrap gap-3">{WEEK.map((w, i) => <label key={w} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={weekdays[i]} onChange={(e) => setWeekdays(weekdays.map((v, j) => (j === i ? e.target.checked : v)))} /> {w}</label>)}</div></Field>
    </div>
  );
  return { rule, slots, ui };
}

function GroupPicker({ groups, value, onChange }: { groups: Group[]; value: string[]; onChange: (v: string[]) => void }) {
  const tags = [...new Set(groups.flatMap((g) => g.tags))];
  return (
    <Field label="Groups" hint="A copy of every post goes to each group you tick.">
      <div className="mb-1 flex flex-wrap gap-1 text-xs"><button type="button" className="underline" onClick={() => onChange(groups.map((g) => g.id))}>All</button><button type="button" className="underline" onClick={() => onChange([])}>None</button>{tags.map((t) => <button key={t} type="button" className="rounded bg-slate-100 px-1.5 dark:bg-slate-800" onClick={() => onChange([...new Set([...value, ...groups.filter((g) => g.tags.includes(t)).map((g) => g.id)])])}>+ {t}</button>)}</div>
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">{groups.map((g) => <label key={g.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={value.includes(g.id)} onChange={(e) => onChange(e.target.checked ? [...value, g.id] : value.filter((x) => x !== g.id))} /> {g.name} <span className="text-xs text-slate-400">{g.size}</span></label>)}</div>
    </Field>
  );
}

function RepeatPlan({ account, groups, tz, onDone }: { account: Account; groups: Group[]; tz: string; onDone: () => void }) {
  const toast = useToast();
  const [sel, setSel] = useState<string[]>(groups.length === 1 ? [groups[0].id] : []);
  const [c, setC] = useState<Content>(emptyContent());
  const { rule, slots, ui } = useSlotControls(tz);
  const total = slots.length * sel.length;
  const perDay = rule.times.length * sel.length;
  const run = useMutation({
    mutationFn: (schedule: boolean) => api.post<{ created: number }>("/posts/plan", { accountId: account.id, groupIds: sel, schedule, rule, ...contentPayload(c) }),
    onSuccess: (r, schedule) => { toast.success(`${r.created} posts ${schedule ? "scheduled" : "saved as drafts"}`); onDone(); },
    onError: (e) => toast.error(errorText(e)),
  });
  const ok = sel.length > 0 && slots.length > 0 && total <= 400 && (c.body.trim() || c.mediaId);
  return (
    <div className="space-y-4">
      <GroupPicker groups={groups} value={sel} onChange={setSel} />
      {ui}
      <ContentFields value={c} onChange={setC} />
      <div className="rounded-lg bg-slate-50 p-3 text-sm dark:bg-slate-800">
        This creates <b>{total}</b> posts{sel.length ? ` (${slots.length} times x ${sel.length} group${sel.length > 1 ? "s" : ""})` : ""}.{slots[0] && <> First: {fmt(slots[0].toISOString(), tz)}. Last: {fmt(slots[slots.length - 1].toISOString(), tz)}.</>}
        {total > 400 && <div className="mt-1 text-red-600">At most 400 at once. Pick fewer days or groups.</div>}
        {perDay > Math.max(1, account.dailyLimit ?? 20) && <div className="mt-1 text-amber-700">That is {perDay} posts a day, more than this number's daily limit. The extra posts will be marked Missed. WhatsApp can also restrict numbers that post a lot of identical text, so vary the wording (use "Rewrite in other words" or the AI plan).</div>}
      </div>
      <div className="flex gap-2"><button className="btn-primary" onClick={() => run.mutate(true)} disabled={!ok || run.isPending}>Schedule {total || ""} posts</button><button className="btn-secondary" onClick={() => run.mutate(false)} disabled={!ok || run.isPending}>Save as drafts</button></div>
    </div>
  );
}

function AiPlan({ account, groups, tz, onDone }: { account: Account; groups: Group[]; tz: string; onDone: () => void }) {
  const toast = useToast();
  const status = useQuery({ queryKey: ["ai-status"], queryFn: () => api.get<{ enabled: boolean; maxDrafts: number }>("/ai/status") });
  const [brief, setBrief] = useState("");
  const [tone, setTone] = useState("friendly and clear");
  const [language, setLanguage] = useState("English");
  const [sel, setSel] = useState<string[]>(groups.length === 1 ? [groups[0].id] : []);
  const { slots, ui } = useSlotControls(tz);
  const [drafts, setDrafts] = useState<string[]>([]);
  const write = useMutation({ mutationFn: () => api.post<{ drafts: string[] }>("/ai/draft", { brief, count: slots.length, tone, language }), onSuccess: (r) => setDrafts(r.drafts), onError: (e) => toast.error(errorText(e)) });
  const names = new Map(groups.map((g) => [g.id, g.name]));
  const create = useMutation({
    mutationFn: (schedule: boolean) => api.post<{ created: number; errors: string[] }>("/posts/import", { accountId: account.id, schedule, aiDrafted: true, rows: drafts.flatMap((b, i) => (b.trim() && slots[i] ? sel.map((g) => ({ sendAt: slots[i].toISOString(), group: names.get(g) ?? "", body: b })) : [])) }),
    onSuccess: (r, schedule) => { toast.success(`${r.created} posts ${schedule ? "scheduled" : "saved as drafts"}`); if (r.errors.length) toast.error(r.errors[0]); onDone(); },
    onError: (e) => toast.error(errorText(e)),
  });
  if (status.isLoading) return <Spinner />;
  if (!status.data?.enabled) return <Empty title="AI drafting is off" text="An administrator can switch it on and add the AI key in Settings. You can still plan posts with Repeat or Import." />;
  const kept = drafts.filter((d) => d.trim()).length;
  return (
    <div className="space-y-4">
      {!drafts.length ? (
        <>
          <p className="text-sm text-slate-500">Describe the community. The AI writes one draft for each planned slot. You read, edit or drop every one before anything is created, and nothing is sent until you schedule it. Only this description goes to the AI service.</p>
          <Field label="About the community" hint="Who is in it, what it is for, topics to cover, events or dates coming up. Do not include personal data."><textarea className="input min-h-32" value={brief} onChange={(e) => setBrief(e.target.value)} maxLength={2000} /></Field>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Tone"><input className="input" value={tone} onChange={(e) => setTone(e.target.value)} /></Field><Field label="Language"><input className="input" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="English, Hinglish, Hindi..." /></Field></div>
          <GroupPicker groups={groups} value={sel} onChange={setSel} />
          {ui}
          <button className="btn-primary" onClick={() => write.mutate()} disabled={brief.trim().length < 20 || !slots.length || slots.length > (status.data.maxDrafts ?? 120) || write.isPending}><Sparkles className="h-4 w-4" /> {write.isPending ? "Writing..." : `Write ${slots.length} drafts`}</button>
          {slots.length > (status.data.maxDrafts ?? 120) && <p className="text-sm text-red-600">That is more than {status.data.maxDrafts} drafts in one go. Pick fewer days or one time a day.</p>}
        </>
      ) : (
        <>
          <GroupPicker groups={groups} value={sel} onChange={setSel} />
          <ul className="space-y-3">{drafts.map((d, i) => <li key={i} className="space-y-1 rounded-lg border border-slate-200 p-2 dark:border-slate-700"><div className="flex items-center justify-between text-xs text-slate-500"><span>{slots[i] ? fmt(slots[i].toISOString(), tz, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "no slot"}</span><button className="hover:text-red-600" onClick={() => setDrafts(drafts.map((x, j) => (j === i ? "" : x)))}>Drop</button></div><textarea className={clsx("input min-h-20", !d.trim() && "opacity-40")} value={d} onChange={(e) => setDrafts(drafts.map((x, j) => (j === i ? e.target.value : x)))} /></li>)}</ul>
          <div className="flex flex-wrap gap-2"><button className="btn-primary" onClick={() => create.mutate(true)} disabled={!kept || !sel.length || create.isPending}>Schedule {kept * Math.max(sel.length, 1)} posts</button><button className="btn-secondary" onClick={() => create.mutate(false)} disabled={!kept || !sel.length || create.isPending}>Save as drafts</button><button className="btn-ghost" onClick={() => setDrafts([])}>Start again</button></div>
        </>
      )}
    </div>
  );
}

function ImportSheet({ account, tz, onDone }: { account: Account; tz: string; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ created: number; errors: string[] } | null>(null);
  const rows = useMemo(() => {
    const parsed = parseCsv(text);
    const body = parsed.length && /date/i.test(parsed[0][0] ?? "") ? parsed.slice(1) : parsed;
    return body.map((r) => { const [date, time, group, ...rest] = r.map((x) => x.trim()); return { date, time: time || "10:00", group: group ?? "", body: rest.join(",").trim() }; });
  }, [text]);
  const run = useMutation({
    mutationFn: (schedule: boolean) => api.post<{ created: number; errors: string[] }>("/posts/import", { accountId: account.id, schedule, rows }),
    onSuccess: (r, schedule) => { setResult(r); toast.success(`${r.created} posts ${schedule ? "scheduled" : "saved as drafts"}`); if (!r.errors.length) onDone(); },
    onError: (e) => toast.error(errorText(e)),
  });
  return (
    <div className="space-y-3 text-sm">
      <p>One post per row with the columns <b>date</b> (2026-11-02), <b>time</b> ({tz}, 10:00), <b>group</b> (its exact name) and <b>message</b>. Paste from a spreadsheet or choose a CSV file. Files and polls are added in the post editor.</p>
      <FilePick accept=".csv,.tsv,text/csv,text/plain" label="Choose a CSV file" onFile={async (f) => { if (f) setText(await f.text()); }} />
      <textarea className="input min-h-56 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={"date,time,group,message\n2026-11-02,10:00,Announcements,Good morning everyone!"} />
      <p>{rows.length} rows read. Rows with a wrong date or group are skipped and listed after the import.</p>
      {result && <div className="rounded-lg border border-slate-200 p-2 dark:border-slate-700"><p>{result.created} created.</p>{result.errors.map((e, i) => <p key={i} className="text-red-600">{e}</p>)}{result.errors.length > 0 && <button className="btn-secondary mt-2" onClick={onDone}>Close</button>}</div>}
      <div className="flex gap-2"><button className="btn-primary" onClick={() => run.mutate(true)} disabled={!rows.length || run.isPending}>Schedule {rows.length} posts</button><button className="btn-secondary" onClick={() => run.mutate(false)} disabled={!rows.length || run.isPending}>Save as drafts</button></div>
    </div>
  );
}
