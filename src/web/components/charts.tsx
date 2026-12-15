import clsx from "clsx";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const GREEN = "#16a34a", RED = "#dc2626", ORANGE = "#f97316", BLUE = "#2563eb";
const axis = { fontSize: 11, fill: "#64748b" };

export function DayChart({ data }: { data: Array<{ day: string; sent: number; failed: number; missed: number }> }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <BarChart data={data} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
        <XAxis dataKey="day" tick={axis} tickFormatter={(d: string) => d.slice(5)} interval="preserveStartEnd" minTickGap={24} />
        <YAxis tick={axis} allowDecimals={false} />
        <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="sent" name="Sent" stackId="a" fill={GREEN} radius={[2, 2, 0, 0]} />
        <Bar dataKey="failed" name="Failed" stackId="a" fill={RED} />
        <Bar dataKey="missed" name="Missed" stackId="a" fill={ORANGE} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function AudienceChart({ data }: { data: Array<{ day: string; size: number; joins: number; leaves: number }> }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <AreaChart data={data} margin={{ top: 4, right: 8, left: -8, bottom: 0 }}>
        <defs><linearGradient id="aud" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={BLUE} stopOpacity={0.35} /><stop offset="100%" stopColor={BLUE} stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
        <XAxis dataKey="day" tick={axis} tickFormatter={(d: string) => d.slice(5)} minTickGap={24} />
        <YAxis tick={axis} allowDecimals={false} domain={["auto", "auto"]} />
        <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8 }} />
        <Area type="monotone" dataKey="size" name="Members" stroke={BLUE} fill="url(#aud)" strokeWidth={2} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Weekday by hour grid. Colour shows the average response (reactions plus replies); the number is how many posts were sent in that slot. */
export function Heatmap({ cells }: { cells: Array<{ weekday: number; hour: number; posts: number; engagement: number }> }) {
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const map = new Map(cells.map((c) => [`${c.weekday}-${c.hour}`, c]));
  const max = Math.max(0.01, ...cells.map((c) => c.engagement));
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[640px]">
        <div className="ml-10 grid grid-cols-24 gap-0.5 text-[10px] text-slate-400" style={{ gridTemplateColumns: "repeat(24, minmax(0, 1fr))" }}>{Array.from({ length: 24 }, (_x, h) => <div key={h} className="text-center">{h % 3 === 0 ? h : ""}</div>)}</div>
        {days.map((d, wd) => (
          <div key={d} className="mt-0.5 flex items-center gap-1">
            <div className="w-9 text-xs text-slate-500">{d}</div>
            <div className="grid flex-1 gap-0.5" style={{ gridTemplateColumns: "repeat(24, minmax(0, 1fr))" }}>
              {Array.from({ length: 24 }, (_x, h) => {
                const c = map.get(`${wd}-${h}`);
                const alpha = c ? 0.15 + 0.85 * (c.engagement / max) : 0;
                return <div key={h} title={c ? `${d} ${h}:00: ${c.posts} posts, ${c.engagement} responses per post` : `${d} ${h}:00: no posts`} className={clsx("flex h-6 items-center justify-center rounded text-[9px]", c ? "text-white" : "bg-slate-100 dark:bg-slate-800")} style={c ? { backgroundColor: `rgba(22,163,74,${alpha})`, color: alpha > 0.5 ? "white" : "#14532d" } : undefined}>{c ? c.posts : ""}</div>;
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Funnel({ steps }: { steps: Array<{ step: string; n: number }> }) {
  const top = Math.max(1, steps[0]?.n ?? 1);
  return (
    <div className="space-y-2">
      {steps.map((s) => (
        <div key={s.step}>
          <div className="mb-0.5 flex justify-between text-sm"><span>{s.step}</span><span className="font-medium">{s.n}<span className="ml-1 text-xs text-slate-400">{Math.round((s.n / top) * 100)}%</span></span></div>
          <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800"><div className="h-2 rounded-full bg-brand-600" style={{ width: `${(s.n / top) * 100}%` }} /></div>
        </div>
      ))}
    </div>
  );
}
