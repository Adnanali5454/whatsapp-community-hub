/**
 * Public API (v1), authenticated with an API key: `Authorization: Bearer ch_...`. Keys have scopes and can be limited to some numbers.
 * posts:write creates DRAFTS only; posts:schedule is the separate permission to approve and schedule them.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireScope } from "../auth";
import { audit } from "../audit";
import { db } from "../db";
import { accounts, groups, mediaBlobs, posts, POST_KINDS, POST_STATUSES } from "../db/schema";
import { body, HttpError, query, type Ctx, type Env } from "../http";
import { cancelPosts, createPosts, deletePosts, listPosts, schedulePosts } from "../posts";
import { getSetting } from "../settings";
import { VERSION } from "../version";

export const v1Routes = new Hono<Env>();

const windows = new Map<string, number[]>();
v1Routes.use("*", async (c, next) => {
  if (c.req.path.endsWith("/openapi.json")) return next();
  const k = c.get("apiKey");
  if (k) {
    const limit = await getSetting<number>("api_rate_limit_per_minute");
    const now = Date.now();
    const recent = (windows.get(k.id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) throw new HttpError(429, "Too many requests. Slow down.", "rate_limited");
    recent.push(now);
    windows.set(k.id, recent);
  }
  return next();
});

const scope = (c: Ctx): string[] | null => { const k = c.get("apiKey")!; return k.accountIds.length ? k.accountIds : null; };
function assertAccount(c: Ctx, accountId: string) {
  const s = scope(c);
  if (s && !s.includes(accountId)) throw new HttpError(404, "That number was not found.", "not_found");
}
const iso = z.string().datetime({ offset: true });

v1Routes.get("/accounts", requireScope("accounts:read"), async (c) => {
  const s = scope(c);
  const rows = await db().select({ id: accounts.id, label: accounts.label, status: accounts.status, phone: accounts.phone, paused: accounts.paused }).from(accounts).where(s ? inArray(accounts.id, s) : undefined).orderBy(asc(accounts.createdAt));
  return c.json({ accounts: rows });
});

v1Routes.get("/groups", requireScope("groups:read"), async (c) => {
  const q = query(c, z.object({ account: z.string().uuid().optional(), enabled: z.enum(["true", "false"]).optional() }));
  const s = scope(c);
  if (q.account) assertAccount(c, q.account);
  const where = [] as ReturnType<typeof eq>[];
  if (q.account) where.push(eq(groups.accountId, q.account));
  else if (s) where.push(inArray(groups.accountId, s) as never);
  if (q.enabled) where.push(eq(groups.postingEnabled, q.enabled === "true"));
  const rows = await db().select({ id: groups.id, accountId: groups.accountId, name: groups.name, kind: groups.kind, size: groups.size, postingEnabled: groups.postingEnabled, tags: groups.tags }).from(groups).where(where.length ? and(...where) : undefined).orderBy(asc(groups.name));
  return c.json({ groups: rows });
});

v1Routes.get("/posts", requireScope("posts:read"), async (c) => {
  const q = query(c, z.object({ account: z.string().uuid().optional(), group: z.string().uuid().optional(), status: z.string().optional(), from: iso.optional(), to: iso.optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }));
  const status = q.status ? q.status.split(",").filter((x): x is (typeof POST_STATUSES)[number] => (POST_STATUSES as readonly string[]).includes(x)) : undefined;
  const rows = await listPosts(null, scope(c), { accountId: q.account, groupId: q.group, status, from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, limit: q.limit, offset: q.offset });
  return c.json({ posts: rows.map(publicPost) });
});

v1Routes.get("/posts/:id", requireScope("posts:read"), async (c) => {
  const [p] = await db().select().from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  assertAccount(c, p.accountId);
  return c.json({ post: publicPost(p) });
});

v1Routes.post("/posts", requireScope("posts:write"), async (c) => {
  const input = await body(c, z.object({
    account: z.string().uuid(), group: z.string().uuid().optional(), groups: z.array(z.string().uuid()).max(100).optional(),
    kind: z.enum(POST_KINDS).default("text"), body: z.string().max(5000).default(""), mediaId: z.string().uuid().nullable().optional(),
    pollOptions: z.array(z.string().max(120)).max(20).optional(), pollMulti: z.boolean().optional(),
    sendAt: z.union([iso, z.array(iso).min(1).max(400)]), schedule: z.boolean().default(false),
  }));
  const k = c.get("apiKey")!;
  if (input.schedule && !k.scopes.includes("posts:schedule") && !k.scopes.includes("*")) throw new HttpError(403, "This key may create drafts only. Scheduling needs the posts:schedule scope.", "forbidden");
  const ids = [...(input.groups ?? []), ...(input.group ? [input.group] : [])];
  const slots = (Array.isArray(input.sendAt) ? input.sendAt : [input.sendAt]).map((s) => new Date(s));
  const r = await createPosts(null, scope(c), { accountId: input.account, groupIds: ids, kind: input.kind, body: input.body, mediaId: input.mediaId, pollOptions: input.pollOptions, pollMulti: input.pollMulti, sendAt: slots, schedule: input.schedule, source: "api" });
  await audit(c, input.schedule ? "api.post_schedule" : "api.post_draft", r.rows[0].id, { count: r.rows.length });
  return c.json({ posts: r.rows.map(publicPost), seriesId: r.seriesId }, 201);
});

v1Routes.post("/posts/:id/schedule", requireScope("posts:schedule"), async (c) => {
  const [p] = await db().select({ accountId: posts.accountId }).from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  assertAccount(c, p.accountId);
  const r = await schedulePosts(null, { ids: [c.req.param("id")] });
  if (!r.scheduled) throw new HttpError(422, r.skipped[0]?.reason ?? "It could not be scheduled.", "invalid");
  await audit(c, "api.post_schedule", c.req.param("id"));
  return c.json(r);
});

v1Routes.post("/posts/:id/cancel", requireScope("posts:write"), async (c) => {
  const [p] = await db().select({ accountId: posts.accountId }).from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  assertAccount(c, p.accountId);
  const r = await cancelPosts(null, { ids: [c.req.param("id")] });
  if (!r.cancelled) throw new HttpError(409, "Only a draft or a scheduled post can be cancelled.", "not_editable");
  return c.json(r);
});

v1Routes.delete("/posts/:id", requireScope("posts:write"), async (c) => {
  const [p] = await db().select({ accountId: posts.accountId }).from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  assertAccount(c, p.accountId);
  return c.json(await deletePosts(null, [c.req.param("id")]));
});

v1Routes.post("/media", requireScope("posts:write"), async (c) => {
  const form = await c.req.parseBody().catch(() => null);
  const file = form?.file;
  if (!(file instanceof File)) throw new HttpError(422, "Send the file as multipart form field \"file\".", "invalid");
  const maxMb = await getSetting<number>("max_upload_mb");
  if (file.size > maxMb * 1024 * 1024) throw new HttpError(413, `The file is larger than ${maxMb} MB.`, "too_large");
  const allowed = (await getSetting<string>("allowed_mime")).split(",").map((x) => x.trim().toLowerCase());
  if (!allowed.includes((file.type || "").toLowerCase())) throw new HttpError(422, `Files of type ${file.type || "unknown"} are not allowed.`, "invalid");
  const data = Buffer.from(await file.arrayBuffer());
  const [m] = await db().insert(mediaBlobs).values({ filename: file.name.replace(/[^\w.\- ]/g, "").slice(0, 120) || "file", mime: file.type, size: data.length, data }).returning({ id: mediaBlobs.id, mime: mediaBlobs.mime, size: mediaBlobs.size });
  return c.json({ media: m }, 201);
});

const publicPost = (p: typeof posts.$inferSelect & { groupName?: string }) => ({
  id: p.id, accountId: p.accountId, groupId: p.groupId, groupName: p.groupName, kind: p.kind, body: p.body, pollOptions: p.pollOptions, sendAt: p.sendAt, status: p.status, error: p.error,
  delivery: p.delivery, deliveredCount: p.deliveredCount, readCount: p.readCount, sentAt: p.sentAt, reactions: p.reactions, replies: p.replies, pollVotes: p.pollVotes, seriesId: p.seriesId, createdAt: p.createdAt,
});

v1Routes.get("/openapi.json", (c) => c.json(openApi(new URL(c.req.url).origin)));

function openApi(origin: string) {
  const bearer = [{ bearer: [] }];
  const id = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };
  return {
    openapi: "3.0.3",
    info: { title: "Community Hub API", version: VERSION, description: "Create, schedule and track WhatsApp community posts. Authenticate with an API key from the admin panel." },
    servers: [{ url: `${origin}/api/v1` }],
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "Keys start with ch_." } } },
    security: bearer,
    paths: {
      "/accounts": { get: { summary: "List numbers (scope accounts:read)", responses: { 200: { description: "OK" } } } },
      "/groups": { get: { summary: "List groups (scope groups:read)", parameters: [{ name: "account", in: "query", schema: { type: "string", format: "uuid" } }, { name: "enabled", in: "query", schema: { type: "boolean" } }], responses: { 200: { description: "OK" } } } },
      "/posts": {
        get: { summary: "List posts (scope posts:read)", parameters: ["account", "group", "status", "from", "to", "limit", "offset"].map((n) => ({ name: n, in: "query", schema: { type: "string" } })), responses: { 200: { description: "OK" } } },
        post: { summary: "Create posts as drafts, or scheduled with schedule=true (scope posts:write; posts:schedule to schedule)", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["account", "sendAt"], properties: { account: { type: "string", format: "uuid" }, group: { type: "string", format: "uuid" }, groups: { type: "array", items: { type: "string", format: "uuid" } }, kind: { type: "string", enum: [...POST_KINDS] }, body: { type: "string" }, mediaId: { type: "string", format: "uuid" }, pollOptions: { type: "array", items: { type: "string" } }, pollMulti: { type: "boolean" }, sendAt: { oneOf: [{ type: "string", format: "date-time" }, { type: "array", items: { type: "string", format: "date-time" } }] }, schedule: { type: "boolean" } } } } } }, responses: { 201: { description: "Created" } } },
      },
      "/posts/{id}": { parameters: [id], get: { summary: "One post", responses: { 200: { description: "OK" } } }, delete: { summary: "Delete a post", responses: { 200: { description: "OK" } } } },
      "/posts/{id}/schedule": { parameters: [id], post: { summary: "Approve and schedule a draft (scope posts:schedule)", responses: { 200: { description: "OK" } } } },
      "/posts/{id}/cancel": { parameters: [id], post: { summary: "Cancel a draft or scheduled post", responses: { 200: { description: "OK" } } } },
      "/media": { post: { summary: "Upload a file (multipart field file)", responses: { 201: { description: "Created" } } } },
    },
  };
}
