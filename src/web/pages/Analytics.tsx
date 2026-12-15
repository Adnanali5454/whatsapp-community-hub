import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import { AudienceChart, DayChart, Funnel, Heatmap } from "../components/charts";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { fmt } from "../lib/time";
import type { Account } from "../lib/types";
import { Badge, ErrorBox, PageHeader, Spinner, Stat, pct } from "../lib/ui";
import { Period, type Overview } from "./Dashboard";

interface GroupStat { id: string; name: string; kind: string; size: number; postingEnabled: boolean; joins: number; leaves: number; messages: number; reactions: number; repliesToUs: number; sizeChange: number; postsSent: number; engagementPerPost: number }

export default function Analytics() {
  const { config } = useAuth();
  const [days, setDays] = useState(30);
  const [account, setAccount] = useState("");
  const [sort, setSort] = useState<keyof GroupStat>("size");
  const qs = `days=${days}${account ? `&account=${account}` : ""}`;
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: async () => (await api.get<{ accounts: Account[] }>("/accounts")).accounts });
  const o = useQuery({ queryKey: ["overview", qs], queryFn: () => api.get<Overview>(`/analytics/overview?${qs}`) });
  const heat = useQuery({ queryKey: ["heatmap", qs], queryFn: () => api.get<{ cells: Array<{ weekday: number; hour: number; posts: number; engagement: number }>; best: Array<{ weekday: number; hour: number; posts: number; engagement: number }> }>(`/analytics/heatmap?${qs}`) });
  const aud = useQuery({ queryKey: ["audience", qs], queryFn: async () => (await api.get<{ series: Array<{ day: string; size: number; joins: number; leaves: number }> }>(`/analytics/audience?${qs}`)).series });
  const gs = useQuery({ queryKey: ["group-stats", qs], queryFn: async () => (await api.get<{ groups: GroupStat[] }>(`/analytics/groups?${qs}`)).groups });
  const top = useQuery({ queryKey: ["top", qs, 15], queryFn: async () => (await api.get<{ posts: Array<{ id: string; kind: string; body: string; groupName: string; sentAt: string; reactions: number; replies: number; pollVotes: Record<string, number>; readCount: number; deliveredCount: number }> }>(`/analytics/top-posts?${qs}&limit=15`)).posts });
  const sorted = useMemo(() => [...(gs.data ?? [])].sort((a, b) => Number(b[sort]) - Number(a[sort])), [gs.data, sort]);
  const exportCsv = () => {
    const head = ["Group", "Members", "Change", "Joins", "Leaves", "Messages", "Reactions", "Replies to us", "Posts sent", "Response per post"];
    const lines = [head, ...sorted.map((g) => [g.name, g.size, g.sizeChange, g.joins, g.leaves, g.messages, g.reactions, g.repliesToUs, g.postsSent, g.engagementPerPost])].map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = `groups-${days}d.csv`;
    a.click();
  };
  const day = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  if (o.isLoading) return <Spinner />;
  if (o.isError) return <ErrorBox error={o.error} retry={() => o.refetch()} />;
  const d = o.data!;
  const th = (key: keyof GroupStat, label: string) => <th className="th cursor-pointer select-none hover:text-slate-900" onClick={() => setSort(key)} aria-sort={sort === key ? "descending" : "none"}>{label}{sort === key ? " v" : ""}</th>;
  return (
    <div className="space-y-5">
      <PageHeader title="Analytics" subtitle="Reach, delivery and response, by day, hour and group. Only counts are collected: message text is never stored." actions={<Period days={days} setDays={setDays} account={account} setAccount={setAccount} accounts={accounts.data ?? []} />} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Posts sent" value={d.kpis.sent} /><Stat label="Read by" value={d.kpis.readersPerPost ?? "n/a"} sub={d.kpis.readReach === null ? "members per post" : `members per post, ${d.kpis.readReach}% of the audience`} /><Stat label="Posts read by someone" value={pct(d.kpis.readRate)} sub={`${d.kpis.read} of ${d.kpis.sent} posts; ${pct(d.kpis.deliveryRate)} delivered`} /><Stat label="Response per post" value={d.kpis.engagementPerPost ?? "n/a"} />
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="card p-4 lg:col-span-2"><div className="mb-2 font-medium">Audience over time</div>{aud.data?.length ? <AudienceChart data={aud.data} /> : <p className="py-10 text-center text-sm text-slate-500">Member counts are recorded each time groups are read. Check back tomorrow.</p>}</div>
        <div className="card p-4"><div className="mb-3 font-medium">Delivery funnel</div><Funnel steps={d.funnel} /><div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800"><div className="mb-1 text-sm font-medium">By type</div><div className="flex flex-wrap gap-1">{d.byKind.map((k) => <Badge key={k.kind}>{k.kind} {k.n}</Badge>)}{!d.byKind.length && <span className="text-sm text-slate-500">Nothing sent yet.</span>}</div></div></div>
      </div>
      <div className="card p-4"><div className="mb-2 font-medium">Posts per day</div><DayChart data={d.perDay} /></div>
      <div className="card p-4">
        <div className="mb-1 font-medium">When your posts get the most response ({d.timezone})</div>
        {heat.data?.best.length ? <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Best slots so far: {heat.data.best.map((b) => `${day[b.weekday]} ${String(b.hour).padStart(2, "0")}:00 (${b.engagement} per post)`).join(" · ")}</p> : <p className="mb-3 text-sm text-slate-500">Colour shows average reactions plus replies; the number is how many posts were sent in that hour. Needs at least two posts per slot to suggest the best times.</p>}
        {heat.data && <Heatmap cells={heat.data.cells} />}
      </div>
      <div className="card p-4">
        <div className="mb-3 flex items-center justify-between"><div className="font-medium">Groups</div><button className="btn-secondary" onClick={exportCsv} disabled={!sorted.length}><Download className="h-4 w-4" /> Export CSV</button></div>
        {gs.isLoading ? <Spinner /> : (
          <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th className="th">Group</th>{th("size", "Members")}{th("sizeChange", "Change")}{th("joins", "Joined")}{th("leaves", "Left")}{th("messages", "Messages")}{th("reactions", "Reactions")}{th("repliesToUs", "Replies to us")}{th("postsSent", "Posts")}{th("engagementPerPost", "Response / post")}</tr></thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{sorted.map((g) => <tr key={g.id}><td className="td"><div className="font-medium">{g.name}</div>{!g.postingEnabled && <span className="text-xs text-slate-400">posting off</span>}</td><td className="td">{g.size.toLocaleString()}</td><td className={`td ${g.sizeChange > 0 ? "text-green-700" : g.sizeChange < 0 ? "text-red-700" : ""}`}>{g.sizeChange > 0 ? "+" : ""}{g.sizeChange}</td><td className="td">{g.joins}</td><td className="td">{g.leaves}</td><td className="td">{g.messages}</td><td className="td">{g.reactions}</td><td className="td">{g.repliesToUs}</td><td className="td">{g.postsSent}</td><td className="td">{g.engagementPerPost}</td></tr>)}</tbody></table></div>
        )}
      </div>
      <div className="card p-4">
        <div className="mb-2 font-medium">Top posts</div>
        {top.data?.length ? <ul className="divide-y divide-slate-100 dark:divide-slate-800">{top.data.map((p) => <li key={p.id} className="flex items-start justify-between gap-3 py-2 text-sm"><div className="min-w-0"><div className="truncate">{p.kind === "poll" ? "[poll] " : ""}{p.body || "(no text)"}</div><div className="text-xs text-slate-500">{p.groupName} · {fmt(p.sentAt, config.timezone)}{Object.keys(p.pollVotes ?? {}).length > 0 ? ` · votes: ${Object.entries(p.pollVotes).map(([k, v]) => `${k} ${v}`).join(", ")}` : ""}</div></div><div className="shrink-0 text-right text-xs text-slate-500"><div>read by {p.readCount}</div><div>{p.reactions} reactions · {p.replies} replies</div></div></li>)}</ul> : <p className="text-sm text-slate-500">Nothing sent in this period yet.</p>}
      </div>
    </div>
  );
}
