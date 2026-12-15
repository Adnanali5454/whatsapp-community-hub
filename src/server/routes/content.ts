import { and, desc, eq, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { aiDraft, aiVariations } from "../ai";
import { audit } from "../audit";
import { requireRole } from "../auth";
import { db } from "../db";
import { mediaBlobs, POST_KINDS, templates } from "../db/schema";
import { body, atLeast, HttpError, type Env } from "../http";
import { cleanPollOptions } from "../posts";
import { getSetting } from "../settings";

export const mediaRoutes = new Hono<Env>();
mediaRoutes.use("*", requireRole("viewer"));

/** Upload one file (multipart field "file"). Size and type limits come from Settings > Media. */
mediaRoutes.post("/", requireRole("editor"), async (c) => {
  const user = c.get("user")!;
  const form = await c.req.parseBody().catch(() => null);
  const file = form?.file;
  if (!(file instanceof File)) throw new HttpError(422, "Choose a file to upload.", "invalid");
  const maxMb = await getSetting<number>("max_upload_mb");
  if (file.size > maxMb * 1024 * 1024) throw new HttpError(413, `The file is larger than the limit of ${maxMb} MB.`, "too_large");
  if (file.size === 0) throw new HttpError(422, "The file is empty.", "invalid");
  const allowed = (await getSetting<string>("allowed_mime")).split(",").map((x) => x.trim().toLowerCase());
  const mime = (file.type || "").toLowerCase();
  if (!allowed.includes(mime)) throw new HttpError(422, `Files of type ${mime || "unknown"} are not allowed. Allowed: ${allowed.join(", ")}.`, "invalid");
  const data = Buffer.from(await file.arrayBuffer());
  const filename = file.name.replace(/[^\w.\- ]/g, "").slice(0, 120) || "file";
  const [m] = await db().insert(mediaBlobs).values({ ownerId: user.id, filename, mime, size: data.length, data }).returning({ id: mediaBlobs.id, filename: mediaBlobs.filename, mime: mediaBlobs.mime, size: mediaBlobs.size });
  await audit(c, "media.upload", m.id, { mime, size: data.length });
  return c.json({ media: m }, 201);
});

mediaRoutes.get("/:id", async (c) => {
  const [m] = await db().select().from(mediaBlobs).where(eq(mediaBlobs.id, c.req.param("id"))).limit(1);
  if (!m) throw new HttpError(404, "File not found.", "not_found");
  return new Response(new Uint8Array(m.data), { headers: { "content-type": m.mime, "content-length": String(m.size), "cache-control": "private, max-age=3600", "content-disposition": `inline; filename="${m.filename}"`, "x-content-type-options": "nosniff" } });
});

export const templateRoutes = new Hono<Env>();
templateRoutes.use("*", requireRole("editor"));

const tplInput = z.object({
  title: z.string().trim().min(1, "give the template a title").max(80), kind: z.enum(POST_KINDS).default("text"), body: z.string().max(5000).default(""),
  mediaId: z.string().uuid().nullable().optional(), pollOptions: z.array(z.string().max(120)).max(20).optional(), shared: z.boolean().default(false),
});

templateRoutes.get("/", async (c) => {
  const u = c.get("user")!;
  const rows = await db().select().from(templates).where(or(eq(templates.ownerId, u.id), eq(templates.shared, true))).orderBy(desc(templates.createdAt));
  return c.json({ templates: rows.map((t) => ({ ...t, mine: t.ownerId === u.id })) });
});

templateRoutes.post("/", async (c) => {
  const u = c.get("user")!;
  const input = await body(c, tplInput);
  if (input.kind === "poll") cleanPollOptions(input.pollOptions);
  const [t] = await db().insert(templates).values({ ownerId: u.id, title: input.title, kind: input.kind, body: input.body, mediaId: input.mediaId ?? null, pollOptions: input.pollOptions ?? [], shared: input.shared }).returning();
  return c.json({ template: t }, 201);
});

templateRoutes.put("/:id", async (c) => {
  const u = c.get("user")!;
  const input = await body(c, tplInput);
  const [t] = await db().select().from(templates).where(eq(templates.id, c.req.param("id"))).limit(1);
  if (!t) throw new HttpError(404, "Template not found.", "not_found");
  if (t.ownerId !== u.id && !atLeast(u, "admin")) throw new HttpError(403, "That template is not yours.", "forbidden");
  const [n] = await db().update(templates).set({ title: input.title, kind: input.kind, body: input.body, mediaId: input.mediaId ?? null, pollOptions: input.pollOptions ?? [], shared: input.shared }).where(eq(templates.id, t.id)).returning();
  return c.json({ template: n });
});

templateRoutes.delete("/:id", async (c) => {
  const u = c.get("user")!;
  const [t] = await db().select().from(templates).where(and(eq(templates.id, c.req.param("id")))).limit(1);
  if (!t) return c.json({ ok: true });
  if (t.ownerId !== u.id && !atLeast(u, "admin")) throw new HttpError(403, "That template is not yours.", "forbidden");
  await db().delete(templates).where(eq(templates.id, t.id));
  return c.json({ ok: true });
});

export const aiRoutes = new Hono<Env>();
aiRoutes.use("*", requireRole("editor"));

aiRoutes.get("/status", async (c) => c.json({ enabled: await getSetting<boolean>("ai_enabled") && !!(await getSetting<string>("ai_api_key")), maxDrafts: await getSetting<number>("ai_max_drafts") }));

/** Post ideas from a short description. Nothing is saved: the person reads and edits every draft first. */
aiRoutes.post("/draft", async (c) => {
  const u = c.get("user")!;
  const input = await body(c, z.object({ brief: z.string().max(2000), count: z.number().int().min(1).max(400), tone: z.string().max(60).optional(), language: z.string().max(40).optional() }));
  const drafts = await aiDraft(u, input);
  await audit(c, "ai.request", "draft", { count: input.count }); // counted after success, so a failed attempt does not use the quota
  return c.json({ drafts });
});

aiRoutes.post("/variations", async (c) => {
  const u = c.get("user")!;
  const input = await body(c, z.object({ text: z.string().min(5).max(4000), count: z.number().int().min(1).max(12).default(3) }));
  const variations = await aiVariations(u, input.text, input.count);
  await audit(c, "ai.request", "variations", { count: input.count });
  return c.json({ variations });
});
