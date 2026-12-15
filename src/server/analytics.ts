/**
 * Analytics: everything the dashboard shows, computed from posts, group_daily and worker data. All queries are limited to the numbers the
 * person may see. Days are calendar days in the platform time zone. Message text is never involved: only counts.
 */
import { sql, type SQL } from "drizzle-orm";
import { visibleAccountIds } from "./access";
import { db } from "./db";
import type { AuthUser } from "./http";
import { HttpError } from "./http";
import { getSetting } from "./settings";

export interface Scope { user: AuthUser; days: number; accountId?: string }

async function accountFilter(scope: Scope, column: SQL): Promise<SQL> {
  const visible = await visibleAccountIds(scope.user);
  if (scope.accountId) {
    if (visible !== "all" && !visible.includes(scope.accountId)) throw new HttpError(404, "That number was not found.", "not_found");
    return sql`${column} = ${scope.accountId}`;
  }
  if (visible === "all") return sql`true`;
  if (!visible.length) return sql`false`;
  return sql`${column} in (${sql.join(visible.map((v) => sql`${v}`), sql`, `)})`;
}

const rows = async <T>(q: SQL): Promise<T[]> => (await db().execute(q)) as unknown as T[];

export async function overview(scope: Scope) {
  const tz = await getSetting<string>("timezone");
  const days = Math.min(Math.max(scope.days, 1), 365);
  const sinceDate = new Date(Date.now() - days * 86_400_000);
  const since = sinceDate.toISOString();
  const af = await accountFilter(scope, sql`p.account_id`);

  const [k] = await rows<Record<string, number>>(sql`
    select
      count(*) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz)::int as sent,
      count(*) filter (where p.status = 'failed' and p.send_at >= ${since}::timestamptz)::int as failed,
      count(*) filter (where p.status = 'missed' and p.send_at >= ${since}::timestamptz)::int as missed,
      count(*) filter (where p.status = 'scheduled' and p.send_at > now())::int as upcoming,
      count(*) filter (where p.status = 'draft')::int as drafts,
      count(*) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and (p.delivered_count > 0 or p.delivery in ('Delivered','Read','Played')))::int as delivered,
      count(*) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and (p.read_count > 0 or p.delivery in ('Read','Played')))::int as read,
      count(*) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz)::int as accepted,
      coalesce(sum(p.read_count) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz), 0)::int as readers,
      coalesce(sum(p.delivered_count) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz), 0)::int as receivers,
      coalesce(sum(g.size) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz), 0)::int as audience_reached,
      coalesce(sum(p.reactions) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz), 0)::int as reactions,
      coalesce(sum(p.replies) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz), 0)::int as replies,
      count(*) filter (where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and p.kind = 'poll')::int as polls
    from posts p join groups g on g.id = p.group_id where ${af}`);

  const perDay = await rows<{ day: string; sent: number; failed: number; missed: number }>(sql`
    select d.day, coalesce(s.n, 0)::int as sent, coalesce(f.n, 0)::int as failed, coalesce(m.n, 0)::int as missed
    from (select to_char(g, 'YYYY-MM-DD') as day from generate_series(((now() at time zone ${tz})::date - (${days - 1})::int)::timestamp, (now() at time zone ${tz})::date::timestamp, interval '1 day') g) d
    left join (select to_char(p.sent_at at time zone ${tz}, 'YYYY-MM-DD') as day, count(*) n from posts p where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and ${af} group by 1) s on s.day = d.day
    left join (select to_char(p.send_at at time zone ${tz}, 'YYYY-MM-DD') as day, count(*) n from posts p where p.status = 'failed' and p.send_at >= ${since}::timestamptz and ${af} group by 1) f on f.day = d.day
    left join (select to_char(p.send_at at time zone ${tz}, 'YYYY-MM-DD') as day, count(*) n from posts p where p.status = 'missed' and p.send_at >= ${since}::timestamptz and ${af} group by 1) m on m.day = d.day
    order by d.day`);

  const byKind = await rows<{ kind: string; n: number }>(sql`select p.kind, count(*)::int as n from posts p where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and ${af} group by p.kind order by n desc`);

  const recentProblems = await rows<{ id: string; status: string; groupName: string; at: string; error: string }>(sql`
    select p.id, p.status, g.name as "groupName", p.send_at as at, p.error from posts p join groups g on g.id = p.group_id
    where p.status in ('failed','missed') and p.send_at >= ${since}::timestamptz and ${af} order by p.send_at desc limit 10`);

  const numbers = await rows<{ id: string; label: string; status: string; paused: boolean; phone: string; lastSeenAt: string | null; errorStreak: number; sent24: number }>(sql`
    select a.id, a.label, a.status, a.paused, a.phone, a.last_seen_at as "lastSeenAt", a.error_streak as "errorStreak",
      (select count(*)::int from posts p where p.account_id = a.id and p.status = 'sent' and p.sent_at >= now() - interval '24 hours') as sent24
    from accounts a where ${await accountFilter(scope, sql`a.id`)} order by a.created_at`);

  const [aud] = await rows<{ members: number; groups: number; enabled: number }>(sql`
    select coalesce(sum(g.size) filter (where g.posting_enabled), 0)::int as members, count(*)::int as groups, count(*) filter (where g.posting_enabled)::int as enabled
    from groups g where ${await accountFilter(scope, sql`g.account_id`)}`);

  const sentTotal = k.sent;
  return {
    days, timezone: tz,
    kpis: {
      ...k, successRate: sentTotal + k.failed + k.missed ? Math.round((sentTotal / (sentTotal + k.failed + k.missed)) * 1000) / 10 : null,
      deliveryRate: sentTotal ? Math.round((k.delivered / sentTotal) * 1000) / 10 : null, readRate: sentTotal ? Math.round((k.read / sentTotal) * 1000) / 10 : null,
      readersPerPost: sentTotal ? Math.round((k.readers / sentTotal) * 10) / 10 : null, readReach: k.audience_reached ? Math.round((k.readers / k.audience_reached) * 1000) / 10 : null,
      engagementPerPost: sentTotal ? Math.round(((k.reactions + k.replies) / sentTotal) * 10) / 10 : null, perDayAverage: Math.round((sentTotal / days) * 10) / 10,
    },
    funnel: [{ step: "Sent", n: sentTotal }, { step: "Accepted", n: k.accepted }, { step: "Delivered", n: k.delivered }, { step: "Read", n: k.read }],
    perDay, byKind, recentProblems, numbers, audience: aud,
  };
}

/** When posts get the most response: sent posts by weekday and hour, with average reactions plus replies. */
export async function heatmap(scope: Scope) {
  const tz = await getSetting<string>("timezone");
  const since = new Date(Date.now() - Math.min(Math.max(scope.days, 7), 365) * 86_400_000).toISOString();
  const af = await accountFilter(scope, sql`p.account_id`);
  const cells = await rows<{ weekday: number; hour: number; posts: number; engagement: number }>(sql`
    select (extract(isodow from p.sent_at at time zone ${tz})::int - 1) as weekday, extract(hour from p.sent_at at time zone ${tz})::int as hour,
      count(*)::int as posts, coalesce(round(avg(p.reactions + p.replies)::numeric, 2), 0)::float as engagement
    from posts p where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and ${af} group by 1, 2 order by 1, 2`);
  const best = [...cells].filter((c) => c.posts >= 2).sort((a, b) => b.engagement - a.engagement).slice(0, 3);
  return { cells, best, timezone: tz };
}

/** Per-group table: size now and change, joins and leaves, inbound activity, our posts and the response they got. */
export async function groupStats(scope: Scope) {
  const days = Math.min(Math.max(scope.days, 1), 365);
  const sinceDate = new Date(Date.now() - days * 86_400_000);
  const since = sinceDate.toISOString();
  const sinceDay = since.slice(0, 10);
  const af = await accountFilter(scope, sql`g.account_id`);
  return rows<Record<string, unknown>>(sql`
    select g.id, g.name, g.kind, g.size, g.posting_enabled as "postingEnabled", g.account_id as "accountId",
      coalesce(d.joins, 0)::int as joins, coalesce(d.leaves, 0)::int as leaves, coalesce(d.messages, 0)::int as messages, coalesce(d.reactions, 0)::int as reactions, coalesce(d.replies, 0)::int as "repliesToUs",
      g.size - coalesce(first.size, g.size) as "sizeChange",
      coalesce(p.sent, 0)::int as "postsSent", coalesce(p.eng, 0)::float as "engagementPerPost"
    from groups g
    left join (select group_id, sum(joins) joins, sum(leaves) leaves, sum(messages) messages, sum(reactions) reactions, sum(replies_to_us) replies from group_daily where day >= ${sinceDay}::date group by group_id) d on d.group_id = g.id
    left join lateral (select size from group_daily gd where gd.group_id = g.id and gd.day >= ${sinceDay}::date order by gd.day asc limit 1) first on true
    left join (select group_id, count(*) sent, round(avg(reactions + replies)::numeric, 2) eng from posts where status = 'sent' and sent_at >= ${since}::timestamptz group by group_id) p on p.group_id = g.id
    where ${af} order by g.size desc`);
}

/** Total audience per day (sum of the latest recorded size of every group). */
export async function audienceSeries(scope: Scope) {
  const days = Math.min(Math.max(scope.days, 1), 365);
  const sinceDay = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const af = await accountFilter(scope, sql`g.account_id`);
  return rows<{ day: string; size: number; joins: number; leaves: number }>(sql`
    select d.day::text as day, sum(d.size)::int as size, sum(d.joins)::int as joins, sum(d.leaves)::int as leaves
    from group_daily d join groups g on g.id = d.group_id where d.day >= ${sinceDay}::date and g.posting_enabled and ${af} group by d.day order by d.day`);
}

export async function topPosts(scope: Scope, limit = 10) {
  const since = new Date(Date.now() - Math.min(Math.max(scope.days, 1), 365) * 86_400_000).toISOString();
  const af = await accountFilter(scope, sql`p.account_id`);
  return rows<Record<string, unknown>>(sql`
    select p.id, p.kind, left(p.body, 140) as body, p.sent_at as "sentAt", g.name as "groupName", p.reactions, p.replies, (p.reactions + p.replies) as engagement, p.poll_votes as "pollVotes", p.delivery, p.read_count as "readCount", p.delivered_count as "deliveredCount"
    from posts p join groups g on g.id = p.group_id where p.status = 'sent' and p.sent_at >= ${since}::timestamptz and ${af} order by engagement desc, p.sent_at desc limit ${Math.min(limit, 50)}`);
}
