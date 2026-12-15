import { and, asc, count, eq, gte, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireAccount, visibleAccountIds, accountAccess } from "../access";
import { audit } from "../audit";
import { requireRole } from "../auth";
import { db } from "../db";
import { accountMembers, accounts, groups, posts, users } from "../db/schema";
import { body, HttpError, atLeast, type Env } from "../http";

export const accountRoutes = new Hono<Env>();
accountRoutes.use("*", requireRole("viewer"));

/** What the browser may see of a number: never the login, and the QR only to people who manage it. */
function view(a: typeof accounts.$inferSelect, access: string, canSeeLink: boolean) {
  return {
    id: a.id, label: a.label, status: a.status, wantConnected: a.wantConnected, phone: a.phone, ownerId: a.ownerId, access,
    lastSeenAt: a.lastSeenAt, linkedAt: a.linkedAt, lastError: a.lastError, dailyLimit: a.dailyLimit, paused: a.paused, pausedReason: a.pausedReason,
    errorStreak: a.errorStreak, testResult: a.testResult, groupsSyncedAt: a.groupsSyncedAt, createdAt: a.createdAt,
    ...(canSeeLink ? { qr: a.qr, pairCode: a.pairCode } : {}),
  };
}

accountRoutes.get("/", async (c) => {
  const user = c.get("user")!;
  const ids = await visibleAccountIds(user);
  const rows = await db().select().from(accounts).where(ids === "all" ? undefined : ids.length ? inArray(accounts.id, ids) : sql`false`).orderBy(asc(accounts.createdAt));
  const groupCounts = await db().select({ accountId: groups.accountId, n: count() }).from(groups).groupBy(groups.accountId);
  const dayAgo = new Date(Date.now() - 86_400_000);
  const sent = await db().select({ accountId: posts.accountId, n: count() }).from(posts).where(and(eq(posts.status, "sent"), gte(posts.sentAt, dayAgo))).groupBy(posts.accountId);
  const owners = await db().select({ id: users.id, name: users.name, email: users.email }).from(users);
  const out = [];
  for (const a of rows) {
    const access = (await accountAccess(user, a.id)) ?? "view";
    const o = owners.find((x) => x.id === a.ownerId);
    out.push({ ...view(a, access, access === "manage"), groups: groupCounts.find((g) => g.accountId === a.id)?.n ?? 0, sentLast24h: sent.find((s) => s.accountId === a.id)?.n ?? 0, ownerName: o ? o.name || o.email : "" });
  }
  return c.json({ accounts: out });
});

accountRoutes.post("/", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const input = await body(c, z.object({ label: z.string().trim().min(1, "give the number a name").max(60) }));
  const [a] = await db().insert(accounts).values({ label: input.label, ownerId: user.id }).returning();
  await audit(c, "account.create", a.id, { label: a.label });
  return c.json({ account: view(a, "manage", true) }, 201);
});

accountRoutes.get("/:id", async (c) => {
  const user = c.get("user")!;
  const a = await requireAccount(user, c.req.param("id"), "view");
  const access = (await accountAccess(user, a.id)) ?? "view";
  return c.json({ account: view(a, access, access === "manage") });
});

accountRoutes.patch("/:id", async (c) => {
  const user = c.get("user")!;
  const a = await requireAccount(user, c.req.param("id"), "manage");
  const input = await body(c, z.object({ label: z.string().trim().min(1).max(60).optional(), dailyLimit: z.number().int().min(1).max(500).nullable().optional(), ownerId: z.string().uuid().optional() }));
  if (input.ownerId && !atLeast(user, "admin")) throw new HttpError(403, "Only an administrator can change who owns a number.", "forbidden");
  const [u] = await db().update(accounts).set({ ...(input.label ? { label: input.label } : {}), ...(input.dailyLimit !== undefined ? { dailyLimit: input.dailyLimit } : {}), ...(input.ownerId ? { ownerId: input.ownerId } : {}) }).where(eq(accounts.id, a.id)).returning();
  await audit(c, "account.update", a.id, input);
  return c.json({ account: view(u, "manage", true) });
});

accountRoutes.delete("/:id", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  await db().delete(accounts).where(eq(accounts.id, a.id)); // posts, groups and the stored login go with it; the worker logs the device out
  await audit(c, "account.delete", a.id, { label: a.label });
  return c.json({ ok: true });
});

/** Start linking: by QR code, or by phone number (WhatsApp then shows a code to type on the phone). */
accountRoutes.post("/:id/link", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  const input = await body(c, z.object({ method: z.enum(["qr", "phone"]).default("qr"), phone: z.string().max(30).optional() }));
  let phone = "";
  if (input.method === "phone") {
    phone = (input.phone ?? "").replace(/\D/g, "");
    if (phone.length < 8 || phone.length > 15) throw new HttpError(422, "Enter the number with its country code, digits only, for example 919812345678.", "invalid");
  }
  await db().update(accounts).set({ wantConnected: true, status: a.status === "connected" ? "connected" : "waiting_scan", qr: "", pairCode: "", pairPhone: phone, lastError: "" }).where(eq(accounts.id, a.id));
  await audit(c, "account.link", a.id, { method: input.method });
  return c.json({ ok: true });
});

accountRoutes.get("/:id/status", async (c) => {
  const user = c.get("user")!;
  const a = await requireAccount(user, c.req.param("id"), "view");
  const access = (await accountAccess(user, a.id)) ?? "view";
  return c.json({ account: view(a, access, access === "manage") });
});

accountRoutes.post("/:id/unlink", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  await db().update(accounts).set({ wantConnected: false, qr: "", pairCode: "", pairPhone: "" }).where(eq(accounts.id, a.id));
  await db().update(posts).set({ status: "cancelled" }).where(and(eq(posts.accountId, a.id), inArray(posts.status, ["draft", "scheduled"])));
  await audit(c, "account.unlink", a.id);
  return c.json({ ok: true });
});

accountRoutes.post("/:id/test", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  if (a.status !== "connected") throw new HttpError(409, "Link the number first.", "not_connected");
  await db().update(accounts).set({ testRequested: true, testResult: "" }).where(eq(accounts.id, a.id));
  await audit(c, "account.test", a.id);
  return c.json({ ok: true });
});

accountRoutes.post("/:id/pause", async (c) => {
  const user = c.get("user")!;
  const a = await requireAccount(user, c.req.param("id"), "manage");
  await db().update(accounts).set({ paused: true, pausedReason: `Paused by ${user.email}` }).where(eq(accounts.id, a.id));
  await audit(c, "account.pause", a.id);
  return c.json({ ok: true });
});

accountRoutes.post("/:id/resume", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  await db().update(accounts).set({ paused: false, pausedReason: "", errorStreak: 0 }).where(eq(accounts.id, a.id));
  await audit(c, "account.resume", a.id);
  return c.json({ ok: true });
});

accountRoutes.post("/:id/refresh-groups", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  await db().update(accounts).set({ groupsSyncedAt: null }).where(eq(accounts.id, a.id));
  return c.json({ ok: true });
});

// ---- who else may use a number

accountRoutes.get("/:id/members", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  const rows = await db().select({ userId: accountMembers.userId, access: accountMembers.access, email: users.email, name: users.name }).from(accountMembers).innerJoin(users, eq(users.id, accountMembers.userId)).where(eq(accountMembers.accountId, a.id));
  return c.json({ members: rows });
});

accountRoutes.put("/:id/members", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "manage");
  const input = await body(c, z.object({ members: z.array(z.object({ userId: z.string().uuid(), access: z.enum(["manage", "post", "view"]) })).max(200) }));
  const valid = input.members.length ? await db().select({ id: users.id }).from(users).where(inArray(users.id, input.members.map((m) => m.userId))) : [];
  if (valid.length !== input.members.length) throw new HttpError(422, "One of the people does not exist.", "invalid");
  await db().transaction(async (tx) => {
    await tx.delete(accountMembers).where(eq(accountMembers.accountId, a.id));
    if (input.members.length) await tx.insert(accountMembers).values(input.members.map((m) => ({ accountId: a.id, userId: m.userId, access: m.access })));
  });
  await audit(c, "account.members", a.id, { count: input.members.length });
  return c.json({ ok: true });
});

// ---- groups of a number

accountRoutes.get("/:id/groups", async (c) => {
  const a = await requireAccount(c.get("user")!, c.req.param("id"), "view");
  const rows = await db().select().from(groups).where(eq(groups.accountId, a.id)).orderBy(asc(groups.kind), asc(groups.name));
  return c.json({ groups: rows });
});

export const groupRoutes = new Hono<Env>();
groupRoutes.use("*", requireRole("editor"));

groupRoutes.patch("/:id", async (c) => {
  const user = c.get("user")!;
  const [g] = await db().select().from(groups).where(eq(groups.id, c.req.param("id"))).limit(1);
  if (!g) throw new HttpError(404, "Group not found.", "not_found");
  await requireAccount(user, g.accountId, "manage");
  const input = await body(c, z.object({ postingEnabled: z.boolean().optional(), tags: z.array(z.string().trim().min(1).max(30)).max(20).optional() }));
  const [u] = await db().update(groups).set({ ...(input.postingEnabled !== undefined ? { postingEnabled: input.postingEnabled } : {}), ...(input.tags ? { tags: [...new Set(input.tags)] } : {}) }).where(eq(groups.id, g.id)).returning();
  if (input.postingEnabled !== undefined) await audit(c, input.postingEnabled ? "group.enable" : "group.disable", g.id, { name: g.name });
  return c.json({ group: u });
});

/** Switch posting on or off for many groups of one number at once, optionally by tag or kind. */
groupRoutes.post("/bulk", async (c) => {
  const user = c.get("user")!;
  const input = await body(c, z.object({ accountId: z.string().uuid(), ids: z.array(z.string().uuid()).max(2000), postingEnabled: z.boolean() }));
  await requireAccount(user, input.accountId, "manage");
  if (!input.ids.length) return c.json({ updated: 0 });
  const r = await db().update(groups).set({ postingEnabled: input.postingEnabled }).where(and(eq(groups.accountId, input.accountId), inArray(groups.id, input.ids))).returning({ id: groups.id });
  await audit(c, input.postingEnabled ? "group.enable_many" : "group.disable_many", input.accountId, { count: r.length });
  return c.json({ updated: r.length });
});
