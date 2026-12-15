import { and, count, desc, eq, gte, ilike, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "../audit";
import { requireRole } from "../auth";
import { db } from "../db";
import { accounts, auditLog, groups, posts, templates, users, webhooks, webhookDeliveries, workerHeartbeat } from "../db/schema";
import { body, query, type Env } from "../http";
import { runRetention } from "../retention";
import { listSettings, updateSettings } from "../settings";
import { VERSION } from "../version";

export const systemRoutes = new Hono<Env>();
export const healthRoutes = new Hono<Env>();

const bootedAt = Date.now();

async function workerState() {
  const [hb] = await db().select().from(workerHeartbeat).where(eq(workerHeartbeat.id, "worker")).limit(1);
  const ageSeconds = hb ? Math.round((Date.now() - hb.at.getTime()) / 1000) : null;
  return { running: ageSeconds !== null && ageSeconds < 60, ageSeconds, info: hb?.info ?? {} };
}

/** Public and minimal: used by load balancers and the sign-in page. */
healthRoutes.get("/health", async (c) => {
  let dbOk = true;
  try { await db().execute(sql`select 1`); } catch { dbOk = false; }
  const w = dbOk ? await workerState() : { running: false };
  return c.json({ ok: dbOk, db: dbOk, worker: w.running, version: VERSION }, dbOk ? 200 : 503);
});

systemRoutes.use("*", requireRole("admin"));

systemRoutes.get("/status", async (c) => {
  const w = await workerState();
  const postCounts = await db().select({ status: posts.status, n: count() }).from(posts).groupBy(posts.status);
  const accountCounts = await db().select({ status: accounts.status, n: count() }).from(accounts).groupBy(accounts.status);
  const [{ u }] = await db().select({ u: count() }).from(users);
  const [{ g }] = await db().select({ g: count() }).from(groups);
  const [{ due }] = await db().select({ due: count() }).from(posts).where(and(eq(posts.status, "scheduled"), sql`${posts.sendAt} <= now()`));
  const [{ pending }] = await db().select({ pending: count() }).from(webhookDeliveries).where(eq(webhookDeliveries.status, "pending"));
  const [{ failed24 }] = await db().select({ failed24: count() }).from(posts).where(and(eq(posts.status, "failed"), gte(posts.createdAt, new Date(Date.now() - 86_400_000))));
  const [{ size }] = await db().execute<{ size: string }>(sql`select pg_size_pretty(pg_database_size(current_database())) as size`) as unknown as Array<{ size: string }>;
  return c.json({
    version: VERSION, node: process.version, uptimeSeconds: Math.round((Date.now() - bootedAt) / 1000), database: { ok: true, size },
    worker: w, users: u, groups: g, posts: Object.fromEntries(postCounts.map((r) => [r.status, r.n])), accounts: Object.fromEntries(accountCounts.map((r) => [r.status, r.n])),
    overdue: due, pendingWebhooks: pending, failedLast24h: failed24,
  });
});

systemRoutes.get("/audit", async (c) => {
  const q = query(c, z.object({ q: z.string().optional(), action: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.number().int().optional() }));
  const where = [] as ReturnType<typeof eq>[];
  if (q.action) where.push(ilike(auditLog.action, `${q.action}%`));
  if (q.before) where.push(sql`${auditLog.id} < ${q.before}` as never);
  if (q.q) where.push(or(ilike(auditLog.userEmail, `%${q.q}%`), ilike(auditLog.target, `%${q.q}%`), ilike(auditLog.action, `%${q.q}%`)) as never);
  const rows = await db().select().from(auditLog).where(where.length ? and(...where) : undefined).orderBy(desc(auditLog.id)).limit(q.limit);
  return c.json({ entries: rows });
});

systemRoutes.post("/purge", async (c) => {
  const removed = await runRetention();
  await audit(c, "system.purge", "", removed);
  return c.json({ removed });
});

/** Emergency stop or resume of all sending, from anywhere in the panel. */
systemRoutes.post("/kill-switch", async (c) => {
  const { on } = await body(c, z.object({ on: z.boolean() }));
  await updateSettings({ kill_switch: on }, c.get("user")!.email);
  await audit(c, on ? "system.kill_switch_on" : "system.kill_switch_off");
  return c.json({ ok: true, on });
});

/**
 * Owner only: a JSON backup of the configuration (people without passwords, numbers without logins, groups, templates, webhooks without secrets and
 * every non-secret setting). Posts and statistics are not included: back the database up for those (see docs/OPERATIONS.md).
 */
systemRoutes.get("/export", requireRole("owner"), async (c) => {
  const [u, a, g, t, w, s] = await Promise.all([
    db().select({ email: users.email, name: users.name, role: users.role, active: users.active }).from(users),
    db().select({ id: accounts.id, label: accounts.label, phone: accounts.phone, status: accounts.status, dailyLimit: accounts.dailyLimit, paused: accounts.paused }).from(accounts),
    db().select({ accountId: groups.accountId, name: groups.name, kind: groups.kind, size: groups.size, postingEnabled: groups.postingEnabled, tags: groups.tags }).from(groups),
    db().select({ title: templates.title, kind: templates.kind, body: templates.body, pollOptions: templates.pollOptions, shared: templates.shared }).from(templates),
    db().select({ name: webhooks.name, url: webhooks.url, events: webhooks.events, active: webhooks.active }).from(webhooks),
    listSettings(),
  ]);
  await audit(c, "system.export");
  c.header("content-disposition", `attachment; filename="community-hub-config-${new Date().toISOString().slice(0, 10)}.json"`);
  return c.json({ exportedAt: new Date().toISOString(), version: VERSION, people: u, numbers: a, groups: g, templates: t, webhooks: w, settings: s.filter((x) => !x.secret && x.changed).map((x) => ({ key: x.key, value: x.value })) });
});
