import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireAccount } from "../access";
import { audit } from "../audit";
import { requireRole } from "../auth";
import { db } from "../db";
import { groups, posts, postEvents, series, POST_KINDS, POST_STATUSES, type PostKind } from "../db/schema";
import { body, HttpError, query, type Env } from "../http";
import { cancelPosts, cleanPollOptions, createPosts, deletePosts, EDITABLE, listPosts, movePost, MAX_POSTS_PER_REQUEST, postEventsFor, schedulePosts, validateContent } from "../posts";
import { getSetting } from "../settings";
import { planSlots, zonedToUtc } from "../../shared/time";

export const postRoutes = new Hono<Env>();
postRoutes.use("*", requireRole("viewer"));

const iso = z.string().datetime({ offset: true });
const kind = z.enum(POST_KINDS);
const content = {
  kind: kind.default("text"), body: z.string().max(5000).default(""), mediaId: z.string().uuid().nullable().optional(),
  pollOptions: z.array(z.string().max(120)).max(20).optional(), pollMulti: z.boolean().optional(), linkPreview: z.boolean().optional(),
};

postRoutes.get("/", async (c) => {
  const q = query(c, z.object({
    account: z.string().uuid().optional(), group: z.string().uuid().optional(), series: z.string().uuid().optional(), status: z.string().optional(),
    from: iso.optional(), to: iso.optional(), q: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(2000).optional(), offset: z.coerce.number().int().min(0).optional(),
  }));
  const status = q.status ? q.status.split(",").filter((s): s is (typeof POST_STATUSES)[number] => (POST_STATUSES as readonly string[]).includes(s)) : undefined;
  const rows = await listPosts(c.get("user"), null, { accountId: q.account, groupId: q.group, seriesId: q.series, status, from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, q: q.q, limit: q.limit, offset: q.offset });
  return c.json({ posts: rows });
});

postRoutes.post("/", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const input = await body(c, z.object({ accountId: z.string().uuid(), groupIds: z.array(z.string().uuid()).min(1).max(100), sendAt: z.union([iso, z.array(iso).min(1).max(MAX_POSTS_PER_REQUEST)]), schedule: z.boolean().default(false), aiDrafted: z.boolean().optional(), ...content }));
  const slots = (Array.isArray(input.sendAt) ? input.sendAt : [input.sendAt]).map((s) => new Date(s));
  const r = await createPosts(user, null, { ...input, sendAt: slots, source: "manual" });
  await audit(c, input.schedule ? "post.schedule" : "post.draft", r.rows[0].id, { count: r.rows.length });
  return c.json({ posts: r.rows, seriesId: r.seriesId }, 201);
});

/**
 * The planner: one message to several groups on many days. Give `rule` (first day, days, weekdays, times in the platform time zone) or explicit `slots`.
 */
postRoutes.post("/plan", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const input = await body(c, z.object({
    accountId: z.string().uuid(), groupIds: z.array(z.string().uuid()).min(1).max(100), schedule: z.boolean().default(false), label: z.string().max(80).optional(),
    rule: z.object({ start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), days: z.number().int().min(1).max(365), weekdays: z.array(z.boolean()).length(7), times: z.array(z.string().regex(/^\d{2}:\d{2}$/)).min(1).max(6) }).optional(),
    slots: z.array(iso).max(MAX_POSTS_PER_REQUEST).optional(), aiDrafted: z.boolean().optional(), ...content,
  }));
  const tz = await getSetting<string>("timezone");
  const slots = input.rule ? planSlots(input.rule, tz) : (input.slots ?? []).map((s) => new Date(s));
  if (!slots.length) throw new HttpError(422, "That plan has no days in it. Check the weekdays and dates.", "invalid");
  const r = await createPosts(user, null, { ...input, sendAt: slots, source: "plan", rule: input.rule as Record<string, unknown> | undefined });
  await audit(c, "post.plan", r.seriesId ?? "", { count: r.rows.length, scheduled: input.schedule });
  return c.json({ created: r.rows.length, seriesId: r.seriesId }, 201);
});

/** Import: one post per row. Rows that cannot be used are returned in `errors` and the rest are created. */
postRoutes.post("/import", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const input = await body(c, z.object({
    accountId: z.string().uuid(), schedule: z.boolean().default(false), aiDrafted: z.boolean().optional(),
    rows: z.array(z.object({ sendAt: iso.optional(), date: z.string().optional(), time: z.string().optional(), group: z.string().max(200), body: z.string().max(5000).default(""), kind: kind.optional(), pollOptions: z.array(z.string().max(120)).optional() })).min(1).max(MAX_POSTS_PER_REQUEST),
  }));
  await requireAccount(user, input.accountId, "post");
  const tz = await getSetting<string>("timezone");
  const gs = await db().select().from(groups).where(eq(groups.accountId, input.accountId));
  const byName = new Map(gs.map((g) => [g.name.trim().toLowerCase(), g]));
  const errors: string[] = [];
  const good: Array<{ at: Date; g: (typeof gs)[number]; body: string; kind: PostKind; poll: string[] }> = [];
  input.rows.forEach((r, i) => {
    const n = i + 1;
    let at: Date | null = null;
    if (r.sendAt) at = new Date(r.sendAt);
    else if (r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date.trim())) at = zonedToUtc(r.date.trim(), /^\d{1,2}:\d{2}$/.test((r.time ?? "").trim()) ? r.time!.trim().padStart(5, "0") : "10:00", tz);
    const g = byName.get(r.group.trim().toLowerCase());
    const k: PostKind = r.kind ?? (r.pollOptions?.length ? "poll" : "text");
    if (!at || isNaN(at.getTime())) errors.push(`Row ${n}: the date or time is not valid (use 2026-11-02 and 10:00).`);
    else if (input.schedule && at.getTime() < Date.now() - 60_000) errors.push(`Row ${n}: that time has already passed.`);
    else if (!g) errors.push(`Row ${n}: no group called "${r.group}".`);
    else if (k !== "text" && k !== "poll") errors.push(`Row ${n}: only text and poll posts can be imported; add files in the post editor.`);
    else if (!r.body.trim() || r.body.length > 4000) errors.push(`Row ${n}: the message is empty or too long.`);
    else if (input.schedule && !g.postingEnabled) errors.push(`Row ${n}: posting is switched off for ${g.name}.`);
    else if (input.schedule && g.kind === "group" && g.size <= 1) errors.push(`Row ${n}: ${g.name} has no other member, so WhatsApp would refuse the post.`);
    else if (k === "poll" && (r.pollOptions ?? []).filter(Boolean).length < 2) errors.push(`Row ${n}: a poll needs at least two options.`);
    else good.push({ at: at!, g, body: r.body.trim(), kind: k, poll: k === "poll" ? cleanPollOptions(r.pollOptions) : [] });
  });
  let seriesId: string | null = null;
  if (good.length) {
    await db().transaction(async (tx) => {
      const [s] = await tx.insert(series).values({ label: "Import", source: "import", createdBy: user.id }).returning({ id: series.id });
      seriesId = s.id;
      await tx.insert(posts).values(good.map((x) => ({ accountId: input.accountId, groupId: x.g.id, seriesId: s.id, kind: x.kind, body: x.body, pollOptions: x.poll, sendAt: x.at, status: (input.schedule ? "scheduled" : "draft") as "scheduled" | "draft", aiDrafted: !!input.aiDrafted, createdBy: user.id })));
    });
  }
  await audit(c, "post.import", seriesId ?? "", { created: good.length, errors: errors.length });
  return c.json({ created: good.length, seriesId, errors: errors.slice(0, 50) });
});

postRoutes.post("/bulk", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const input = await body(c, z.object({ ids: z.array(z.string().uuid()).min(1).max(1000), action: z.enum(["schedule", "cancel", "delete", "shift"]), minutes: z.number().int().min(-525600).max(525600).optional() }));
  if (input.action === "schedule") return c.json(await schedulePosts(user, { ids: input.ids }));
  if (input.action === "cancel") return c.json(await cancelPosts(user, { ids: input.ids }));
  if (input.action === "delete") return c.json(await deletePosts(user, input.ids));
  const rows = await db().select().from(posts).where(inArray(posts.id, input.ids));
  let moved = 0;
  for (const p of rows) {
    await requireAccount(user, p.accountId, "post");
    if (!p.sendAt || !EDITABLE.includes(p.status)) continue;
    await movePost(user, p.id, new Date(p.sendAt.getTime() + (input.minutes ?? 0) * 60000));
    moved++;
  }
  return c.json({ moved });
});

postRoutes.post("/series/:id/schedule", requireRole("editor"), async (c) => {
  const r = await schedulePosts(c.get("user")!, { seriesId: c.req.param("id") });
  await audit(c, "series.schedule", c.req.param("id"), { scheduled: r.scheduled });
  return c.json(r);
});
postRoutes.post("/series/:id/cancel", requireRole("editor"), async (c) => {
  const r = await cancelPosts(c.get("user")!, { seriesId: c.req.param("id") });
  await audit(c, "series.cancel", c.req.param("id"), { cancelled: r.cancelled });
  return c.json(r);
});

postRoutes.get("/:id", async (c) => {
  const [p] = await db().select().from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  await requireAccount(c.get("user")!, p.accountId, "view");
  return c.json({ post: p });
});

postRoutes.get("/:id/events", async (c) => c.json({ events: await postEventsFor(c.get("user")!, c.req.param("id")) }));

postRoutes.patch("/:id", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const [p] = await db().select().from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  await requireAccount(user, p.accountId, "post");
  if (!EDITABLE.includes(p.status)) throw new HttpError(409, "This post can no longer be edited.", "not_editable");
  const input = await body(c, z.object({ ...Object.fromEntries(Object.entries(content).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])), groupId: z.string().uuid().optional(), sendAt: iso.optional(), schedule: z.boolean().optional() }) as z.ZodType<{
    kind?: PostKind; body?: string; mediaId?: string | null; pollOptions?: string[]; pollMulti?: boolean; linkPreview?: boolean; groupId?: string; sendAt?: string; schedule?: boolean;
  }>);
  const next = { kind: input.kind ?? p.kind, body: input.body ?? p.body, mediaId: input.mediaId === undefined ? p.mediaId : input.mediaId, pollOptions: input.pollOptions ?? p.pollOptions };
  await validateContent(next.kind, next.body, next.mediaId, next.pollOptions, !!input.schedule);
  if (input.groupId) {
    const [g] = await db().select({ id: groups.id }).from(groups).where(and(eq(groups.id, input.groupId), eq(groups.accountId, p.accountId))).limit(1);
    if (!g) throw new HttpError(422, "Pick a group of this number.", "invalid");
  }
  const [u] = await db().update(posts).set({
    kind: next.kind, body: next.body, mediaId: next.mediaId, pollOptions: next.kind === "poll" ? cleanPollOptions(next.pollOptions) : [],
    ...(input.pollMulti !== undefined ? { pollMulti: input.pollMulti } : {}), ...(input.linkPreview !== undefined ? { linkPreview: input.linkPreview } : {}),
    ...(input.groupId ? { groupId: input.groupId } : {}), ...(input.sendAt ? { sendAt: new Date(input.sendAt) } : {}),
    ...(p.status === "failed" || p.status === "missed" || p.status === "cancelled" ? { status: "draft" as const, error: "" } : {}),
  }).where(eq(posts.id, p.id)).returning();
  await db().insert(postEvents).values({ postId: p.id, event: "edited" });
  if (input.schedule) {
    const r = await schedulePosts(user, { ids: [p.id] });
    if (!r.scheduled) throw new HttpError(422, r.skipped[0]?.reason ?? "It could not be scheduled.", "invalid");
  }
  const [fresh] = await db().select().from(posts).where(eq(posts.id, p.id)).limit(1);
  void u;
  return c.json({ post: fresh });
});

postRoutes.post("/:id/move", requireRole("editor"), async (c) => {
  const { sendAt } = await body(c, z.object({ sendAt: iso }));
  const p = await movePost(c.get("user")!, c.req.param("id"), new Date(sendAt));
  await audit(c, "post.move", p.id);
  return c.json({ post: p });
});

postRoutes.post("/:id/schedule", requireRole("editor"), async (c) => {
  const r = await schedulePosts(c.get("user")!, { ids: [c.req.param("id")] });
  if (!r.scheduled) throw new HttpError(422, r.skipped[0]?.reason ?? "It could not be scheduled.", "invalid");
  await audit(c, "post.schedule", c.req.param("id"));
  return c.json(r);
});

postRoutes.post("/:id/cancel", requireRole("editor"), async (c) => {
  const r = await cancelPosts(c.get("user")!, { ids: [c.req.param("id")] });
  if (!r.cancelled) throw new HttpError(409, "Only a draft or a scheduled post can be cancelled.", "not_editable");
  await audit(c, "post.cancel", c.req.param("id"));
  return c.json(r);
});

postRoutes.post("/:id/duplicate", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const [p] = await db().select().from(posts).where(eq(posts.id, c.req.param("id"))).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  await requireAccount(user, p.accountId, "post");
  const [n] = await db().insert(posts).values({ accountId: p.accountId, groupId: p.groupId, kind: p.kind, body: p.body, mediaId: p.mediaId, pollOptions: p.pollOptions, pollMulti: p.pollMulti, linkPreview: p.linkPreview, sendAt: p.sendAt ? new Date(p.sendAt.getTime() + 86_400_000) : null, status: "draft", createdBy: user.id }).returning();
  return c.json({ post: n }, 201);
});

postRoutes.delete("/:id", requireRole("editor"), async (c) => {
  const r = await deletePosts(c.get("user")!, [c.req.param("id")]);
  if (!r.deleted) throw new HttpError(409, "This post is being sent right now.", "sending");
  await audit(c, "post.delete", c.req.param("id"));
  return c.json(r);
});
