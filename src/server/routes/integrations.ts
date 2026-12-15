import { desc, eq, and } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "../audit";
import { requireRole } from "../auth";
import { encrypt, randomToken, sha256 } from "../crypto";
import { db } from "../db";
import { apiKeys, webhookDeliveries, webhooks } from "../db/schema";
import { EVENT_NAMES, emitEvent } from "../events";
import { body, HttpError, query, type Env } from "../http";
import { getSetting } from "../settings";
import { assertPublicUrl } from "../ssrf";

export const API_SCOPES = ["posts:read", "posts:write", "posts:schedule", "groups:read", "accounts:read", "*"] as const;

export const apiKeyRoutes = new Hono<Env>();
apiKeyRoutes.use("*", requireRole("admin"));

apiKeyRoutes.get("/", async (c) => {
  const rows = await db().select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, scopes: apiKeys.scopes, accountIds: apiKeys.accountIds, lastUsedAt: apiKeys.lastUsedAt, revokedAt: apiKeys.revokedAt, createdAt: apiKeys.createdAt }).from(apiKeys).orderBy(desc(apiKeys.createdAt));
  return c.json({ keys: rows, scopes: API_SCOPES });
});

/** The key is shown once, here. Only its hash is stored. */
apiKeyRoutes.post("/", async (c) => {
  const input = await body(c, z.object({ name: z.string().trim().min(1).max(60), scopes: z.array(z.enum(API_SCOPES)).min(1).default(["posts:read", "posts:write"]), accountIds: z.array(z.string().uuid()).max(100).default([]) }));
  const key = `ch_${randomToken(30)}`;
  const [k] = await db().insert(apiKeys).values({ name: input.name, prefix: key.slice(0, 10), keyHash: sha256(key), scopes: input.scopes, accountIds: input.accountIds, createdBy: c.get("user")!.id }).returning({ id: apiKeys.id });
  await audit(c, "apikey.create", k.id, { name: input.name, scopes: input.scopes });
  return c.json({ id: k.id, key }, 201);
});

apiKeyRoutes.post("/:id/revoke", async (c) => {
  const [k] = await db().update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, c.req.param("id"))).returning({ name: apiKeys.name });
  if (!k) throw new HttpError(404, "Key not found.", "not_found");
  await audit(c, "apikey.revoke", c.req.param("id"), { name: k.name });
  return c.json({ ok: true });
});

export const webhookRoutes = new Hono<Env>();
webhookRoutes.use("*", requireRole("admin"));

const hookInput = z.object({ name: z.string().trim().min(1).max(60), url: z.string().url().max(500), events: z.array(z.enum([...EVENT_NAMES, "*"] as [string, ...string[]])).min(1).default(["*"]), active: z.boolean().default(true) });
const hookView = (h: typeof webhooks.$inferSelect) => ({ id: h.id, name: h.name, url: h.url, events: h.events, active: h.active, lastStatus: h.lastStatus, createdAt: h.createdAt, hasSecret: !!h.secret });

webhookRoutes.get("/", async (c) => c.json({ webhooks: (await db().select().from(webhooks).orderBy(desc(webhooks.createdAt))).map(hookView), events: EVENT_NAMES }));

webhookRoutes.post("/", async (c) => {
  const input = await body(c, hookInput);
  try { await assertPublicUrl(input.url, await getSetting<boolean>("webhook_allow_private")); } catch (e) { throw new HttpError(422, (e as Error).message, "invalid"); }
  const secret = randomToken(24);
  const [h] = await db().insert(webhooks).values({ name: input.name, url: input.url, events: input.events, active: input.active, secret: encrypt(secret), createdBy: c.get("user")!.id }).returning();
  await audit(c, "webhook.create", h.id, { url: h.url });
  return c.json({ webhook: hookView(h), secret }, 201); // the signing secret is shown once
});

webhookRoutes.patch("/:id", async (c) => {
  const input = await body(c, hookInput.partial());
  if (input.url) { try { await assertPublicUrl(input.url, await getSetting<boolean>("webhook_allow_private")); } catch (e) { throw new HttpError(422, (e as Error).message, "invalid"); } }
  const [h] = await db().update(webhooks).set(input).where(eq(webhooks.id, c.req.param("id"))).returning();
  if (!h) throw new HttpError(404, "Webhook not found.", "not_found");
  await audit(c, "webhook.update", h.id);
  return c.json({ webhook: hookView(h) });
});

webhookRoutes.delete("/:id", async (c) => {
  await db().delete(webhooks).where(eq(webhooks.id, c.req.param("id")));
  await audit(c, "webhook.delete", c.req.param("id"));
  return c.json({ ok: true });
});

webhookRoutes.get("/:id/deliveries", async (c) => {
  const q = query(c, z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }));
  const rows = await db().select({ id: webhookDeliveries.id, event: webhookDeliveries.event, status: webhookDeliveries.status, attempts: webhookDeliveries.attempts, lastCode: webhookDeliveries.lastCode, lastError: webhookDeliveries.lastError, createdAt: webhookDeliveries.createdAt, deliveredAt: webhookDeliveries.deliveredAt, nextAttemptAt: webhookDeliveries.nextAttemptAt })
    .from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, c.req.param("id"))).orderBy(desc(webhookDeliveries.id)).limit(q.limit);
  return c.json({ deliveries: rows });
});

webhookRoutes.post("/:id/test", async (c) => {
  const [h] = await db().select().from(webhooks).where(eq(webhooks.id, c.req.param("id"))).limit(1);
  if (!h) throw new HttpError(404, "Webhook not found.", "not_found");
  await db().insert(webhookDeliveries).values({ webhookId: h.id, event: "webhook.test", payload: { event: "webhook.test", at: new Date().toISOString(), data: { message: "This is a test from Community Hub." } } });
  return c.json({ ok: true });
});

webhookRoutes.post("/deliveries/:id/retry", async (c) => {
  const [d] = await db().update(webhookDeliveries).set({ status: "pending", attempts: 0, nextAttemptAt: new Date(), lastError: "" }).where(and(eq(webhookDeliveries.id, Number(c.req.param("id"))), eq(webhookDeliveries.status, "failed"))).returning({ id: webhookDeliveries.id });
  if (!d) throw new HttpError(404, "Only failed deliveries can be retried.", "not_found");
  return c.json({ ok: true });
});

void emitEvent;
