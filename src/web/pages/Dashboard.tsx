import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { AudienceChart, DayChart, Funnel, Heatmap } from "../components/charts";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import type { Account } from "../lib/types";
import { fmt, ago } from "../lib/time";
import { Badge, Empty, ErrorBox, PageHeader, Spinner, Stat, StatusBadge, pct } from "../lib/ui";

export interface Overview {
  days: number; timezone: string;
  kpis: { sent: number; failed: number; missed: number; upcoming: number; drafts: number; delivered: number; read: number; readers: number; receivers: number; readersPerPost: number | null; readReach: number | null; accepted: number; reactions: number; replies: number; polls: number; successRate: number | null; deliveryRate: number | null; readRate: number | null; engagementPerPost: number | null; perDayAverage: number };
  funnel: Array<{ step: string; n: number }>; perDay: Array<{ day: string; sent: number; failed: number; missed: number }>; byKind: Array<{ kind: string; n: number }>;
  recentProblems: Array<{ id: string; status: string; groupName: string; at: string; error: string }>;
  numbers: Array<{ id: string; label: string; status: string; paused: boolean; phone: string; lastSeenAt: string | null; errorStreak: number; sent24: number }>;
  audience: { members: number; groups: number; enabled: number };
}

export function Period({ days, setDays, account, setAccount, accounts }: { days: number; setDays: (n: number) => void; account: string; setAccount: (a: string) => void; accounts: Account[] }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {accounts.length > 1 && <select className="input !w-auto" value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Number"><option value="">All numbers</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select>}
      <select className="input !w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">{[7, 14, 30, 60, 90, 180, 365].map((n) => <option key={n} value={n}>Last {n} days</option>)}</select>
    </div>
  );
}

export default function Dashboard() {
  const { config, me } = useAuth();
  const [days, setDays] = useState(30);
  const [account, setAccount] = useState("");
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: async () => (await api.get<{ accounts: Account[] }>("/accounts")).accounts });
  const qs = `days=${days}${account ? `&account=${account}` : ""}`;
  return <DashboardBody days={days} setDays={setDays} account={account} setAccount={setAccount} accounts={accounts.data ?? []} qs={qs} tz={config.timezone} name={me?.name || ""} />;
}

function DashboardBody({ days, setDays, account, setAccount, accounts, qs, tz, name }: { days: number; setDays: (n: number) => void; account: string; setAccount: (a: string) => void; accounts: Account[]; qs: string; tz: string; name: string }) {
  const o = useQuery({ queryKey: ["overview", qs], queryFn: () => api.get<Overview>(`/analytics/overview?${qs}`), refetchInterval: 30_000 });
  const heat = useQuery({ queryKey: ["heatmap", qs], queryFn: () => api.get<{ cells: Array<{ weekday: number; hour: number; posts: number; engagement: number }>; best: Array<{ weekday: number; hour: number; posts: number; engagement: number }> }>(`/analytics/heatmap?${qs}`) });
  const top = useQuery({ queryKey: ["top", qs], queryFn: () => api.get<{ posts: Array<{ id: string; body: string; groupName: string; sentAt: string; reactions: number; replies: number }> }>(`/analytics/top-posts?${qs}&limit=5`) });
  const first = name.split(" ")[0];
  if (o.isLoading) return <Spinner />;
  if (o.isError) return <ErrorBox error={o.error} retry={() => o.refetch()} />;
  const d = o.data!;
  const k = d.kpis;
  const attention = d.numbers.filter((n) => n.paused || ["error", "logged_out", "not_linked"].includes(n.status));
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return (
    <div>
      <PageHeader title={first ? `Hello, ${first}` : "Dashboard"} subtitle="How your community posts are doing, and what needs attention." actions={<Period days={days} setDays={setDays} account={account} setAccount={setAccount} accounts={accounts} />} />
      {!d.numbers.length && <Empty title="Link your first WhatsApp number" text="Add a number, scan the QR code, then choose the groups you want to post to." action={<Link className="btn-primary" to="/numbers">Go to numbers</Link>} />}
      {!!d.numbers.length && (
        <div className="space-y-5">
          {(attention.length > 0 || d.recentProblems.length > 0) && (
            <div className="card border-amber-300 bg-amber-50 p-4 dark:bg-amber-950/30">
              <div className="mb-2 flex items-center gap-2 font-medium text-amber-900 dark:text-amber-200"><AlertTriangle className="h-4 w-4" /> Needs attention</div>
              <ul className="space-y-1 text-sm">
                {attention.map((n) => <li key={n.id}><b>{n.label}</b>: {n.paused ? "paused" : n.status.replace("_", " ")} <Link className="underline" to="/numbers">Open numbers</Link></li>)}
                {d.recentProblems.slice(0, 4).map((p) => <li key={p.id}><Badge tone={p.status === "failed" ? "red" : "orange"}>{p.status}</Badge> {p.groupName} · {fmt(p.at, tz)}{p.error ? `: ${p.error.slice(0, 110)}` : ""}</li>)}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Posts sent" value={k.sent} sub={`${k.perDayAverage} a day on average`} />
            <Stat label="Success rate" value={pct(k.successRate)} tone={k.successRate !== null && k.successRate < 90 ? "warn" : "good"} sub={`${k.failed} failed, ${k.missed} missed`} />
            <Stat label="Read by" value={k.readersPerPost ?? "n/a"} sub={k.readReach === null ? "members per post (needs receipts)" : `members per post, ${k.readReach}% of the audience`} />
            <Stat label="Response per post" value={k.engagementPerPost ?? "n/a"} sub={`${k.reactions} reactions, ${k.replies} replies`} />
            <Stat label="Coming up" value={k.upcoming} sub={<Link className="underline" to="/calendar">Open calendar</Link>} />
            <Stat label="Drafts" value={k.drafts} sub="not scheduled yet" />
            <Stat label="Audience" value={d.audience.members.toLocaleString()} sub={`${d.audience.enabled} of ${d.audience.groups} groups switched on`} />
            <Stat label="Polls sent" value={k.polls} />
          </div>
          <div className="grid gap-5 lg:grid-cols-3">
            <div className="card p-4 lg:col-span-2"><div className="mb-2 font-medium">Posts per day</div><DayChart data={d.perDay} /></div>
            <div className="card p-4"><div className="mb-3 font-medium">Delivery funnel</div><Funnel steps={d.funnel} /></div>
          </div>
          <div className="grid gap-5 lg:grid-cols-3">
            <div className="card p-4 lg:col-span-2">
              <div className="mb-2 flex items-center justify-between"><div className="font-medium">Best times to post</div><Link className="text-sm text-brand-600 hover:underline" to="/analytics">Full analytics <ArrowRight className="inline h-3 w-3" /></Link></div>
              {heat.data && heat.data.best.length > 0 ? <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Your posts get the most response on {heat.data.best.map((b) => `${day[b.weekday]} at ${String(b.hour).padStart(2, "0")}:00`).join(", ")}.</p> : <p className="mb-3 text-sm text-slate-500">Send a few more posts to see which days and hours work best.</p>}
              {heat.data && <Heatmap cells={heat.data.cells} />}
            </div>
            <div className="card p-4">
              <div className="mb-3 font-medium">Numbers</div>
              <ul className="space-y-3">{d.numbers.map((n) => <li key={n.id} className="flex items-center justify-between gap-2 text-sm"><div className="min-w-0"><div className="truncate font-medium">{n.label}</div><div className="text-xs text-slate-500">{n.phone ? `+${n.phone} · ` : ""}seen {ago(n.lastSeenAt)} · {n.sent24} sent in 24 h</div></div><div className="flex gap-1">{n.paused && <Badge tone="amber">paused</Badge>}<StatusBadge status={n.status} /></div></li>)}</ul>
            </div>
          </div>
          <div className="card p-4">
            <div className="mb-2 font-medium">Top posts</div>
            {top.data?.posts.length ? <ul className="divide-y divide-slate-100 dark:divide-slate-800">{top.data.posts.map((p) => <li key={p.id} className="flex items-start justify-between gap-3 py-2 text-sm"><div className="min-w-0"><div className="truncate">{p.body || "(no text)"}</div><div className="text-xs text-slate-500">{p.groupName} · {fmt(p.sentAt, tz)}</div></div><div className="shrink-0 text-xs text-slate-500">{p.reactions} reactions · {p.replies} replies</div></li>)}</ul> : <p className="text-sm text-slate-500">Nothing sent in this period yet.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
void AudienceChart;
