import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmt } from "../../lib/time";
import { Empty, ErrorBox, PageHeader, Spinner } from "../../lib/ui";

interface Entry { id: number; at: string; userEmail: string; action: string; target: string; detail: Record<string, unknown>; ip: string }

export default function ActivityLog() {
  const { config } = useAuth();
  const [q, setQ] = useState("");
  const [prefix, setPrefix] = useState("");
  const query = useInfiniteQuery({
    queryKey: ["audit", q, prefix], initialPageParam: 0 as number,
    queryFn: async ({ pageParam }) => (await api.get<{ entries: Entry[] }>(`/system/audit?limit=100${q ? `&q=${encodeURIComponent(q)}` : ""}${prefix ? `&action=${prefix}` : ""}${pageParam ? `&before=${pageParam}` : ""}`)).entries,
    getNextPageParam: (last) => (last.length === 100 ? last[last.length - 1].id : undefined),
  });
  const rows = query.data?.pages.flat() ?? [];
  return (
    <div>
      <PageHeader title="Activity log" subtitle="Who did what and when: sign-ins, people, settings, numbers, posts, API keys. Secrets and message text are never recorded." />
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="input !w-64" placeholder="Search person, target or action" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !w-auto" value={prefix} onChange={(e) => setPrefix(e.target.value)} aria-label="Area"><option value="">Everything</option>{["auth", "user", "settings", "account", "group", "post", "series", "apikey", "webhook", "api", "ai", "media", "system"].map((a) => <option key={a} value={a}>{a}</option>)}</select>
      </div>
      {query.isLoading ? <Spinner /> : query.isError ? <ErrorBox error={query.error} /> : !rows.length ? <Empty title="Nothing here" /> : (
        <div className="card overflow-x-auto"><table className="w-full text-sm"><thead className="bg-slate-50 dark:bg-slate-800/50"><tr><th className="th">When</th><th className="th">Who</th><th className="th">Action</th><th className="th">Target</th><th className="th">Details</th></tr></thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">{rows.map((e) => <tr key={e.id}><td className="td whitespace-nowrap text-slate-500">{fmt(e.at, config.timezone, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })}</td><td className="td">{e.userEmail || "system"}</td><td className="td font-medium">{e.action}</td><td className="td max-w-xs truncate font-mono text-xs">{e.target}</td><td className="td max-w-sm truncate text-xs text-slate-500">{Object.keys(e.detail ?? {}).length ? JSON.stringify(e.detail) : ""}</td></tr>)}</tbody></table></div>
      )}
      {query.hasNextPage && <div className="mt-3 text-center"><button className="btn-secondary" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>Load more</button></div>}
    </div>
  );
}
