/**
 * Posts: creating, validating, scheduling, moving and cancelling. The REST routes, the public API and the MCP tools all go through here so the
 * rules are the same everywhere.
 *
 * A post is a draft until someone schedules it. Scheduling is the approval: it checks everything that can be checked now (the group, the
 * file, the time) so mistakes show up when the post is made, not when the worker tries to send it.
 */
import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { requireAccount, visibleAccountIds } from "./access";
import { db } from "./db";
import { groups, mediaBlobs, posts, postEvents, series, type PostKind, type PostStatus } from "./db/schema";
import { HttpError, type AuthUser } from "./http";

export const MAX_BODY = 4000;
export const MAX_CAPTION = 1000;
export const MAX_POSTS_PER_REQUEST = 400;
export const EDITABLE: PostStatus[] = ["draft", "scheduled", "failed", "missed", "cancelled"];

export interface PostInput {
  accountId: string;
  groupIds: string[];
  kind: PostKind;
  body?: string;
  mediaId?: string | null;
  pollOptions?: string[];
  pollMulti?: boolean;
  linkPreview?: boolean;
  /** one post per group per time */
  sendAt: Date[];
  schedule: boolean;
  source?: "manual" | "plan" | "import" | "ai" | "api";
  label?: string;
  rule?: Record<string, unknown>;
  aiDrafted?: boolean;
}

export interface Actor { kind: "user"; user: AuthUser }

const MEDIA_KIND: Record<string, PostKind[]> = { "image/": ["image"], "video/": ["video"], "application/pdf": ["document"] };

export function cleanPollOptions(raw: string[] | undefined): string[] {
  const opts = [...new Set((raw ?? []).map((x) => x.trim().slice(0, 100)).filter(Boolean))];
  if (opts.length < 2 || opts.length > 12) throw new HttpError(422, "A poll needs 2 to 12 different options.", "invalid");
  return opts;
}

/** Check a post's content for its kind. Throws a message a person can act on. */
export async function validateContent(kind: PostKind, body: string, mediaId: string | null | undefined, pollOptions: string[] | undefined, forSchedule: boolean) {
  const text = body.trim();
  if (kind === "text") {
    if (forSchedule && !text) throw new HttpError(422, "Write the message first.", "invalid");
    if (text.length > MAX_BODY) throw new HttpError(422, `A message can be at most ${MAX_BODY} characters.`, "invalid");
  } else if (kind === "poll") {
    if (!text) throw new HttpError(422, "Write the poll question.", "invalid");
    if (text.length > 250) throw new HttpError(422, "A poll question can be at most 250 characters.", "invalid");
    cleanPollOptions(pollOptions);
  } else {
    if (text.length > MAX_CAPTION) throw new HttpError(422, `A caption can be at most ${MAX_CAPTION} characters.`, "invalid");
    if (!mediaId) { if (forSchedule) throw new HttpError(422, "Add the file to send.", "invalid"); return; }
    const [m] = await db().select({ mime: mediaBlobs.mime }).from(mediaBlobs).where(eq(mediaBlobs.id, mediaId)).limit(1);
    if (!m) throw new HttpError(422, "The file was not found. Upload it again.", "invalid");
    const allowed = Object.entries(MEDIA_KIND).find(([prefix]) => m.mime.startsWith(prefix))?.[1] ?? [];
    if (!allowed.includes(kind)) throw new HttpError(422, `A ${m.mime} file cannot be sent as ${kind === "document" ? "a document" : `an ${kind}`}.`, "invalid");
  }
}

/** Group checks that stop a post at scheduling time. */
async function checkGroupsForSchedule(ids: string[], accountId: string) {
  const rows = await db().select().from(groups).where(and(eq(groups.accountId, accountId), inArray(groups.id, ids)));
  if (rows.length !== new Set(ids).size) throw new HttpError(422, "Pick groups of this number.", "invalid");
  for (const g of rows) {
    if (!g.postingEnabled) throw new HttpError(422, `Posting is switched off for "${g.name}". Switch it on first.`, "invalid");
    if (g.kind === "group" && g.size <= 1) throw new HttpError(422, `"${g.name}" has no other member, and WhatsApp refuses posts to it. Add someone first.`, "invalid");
    if (g.announceOnly && !g.iAmAdmin) throw new HttpError(422, `Only admins can post in "${g.name}" and this number is not an admin there.`, "invalid");
  }
  return rows;
}

export async function createPosts(user: AuthUser | null, apiAccountScope: string[] | null, input: PostInput) {
  if (user) await requireAccount(user, input.accountId, "post");
  else if (apiAccountScope && !apiAccountScope.includes(input.accountId)) throw new HttpError(403, "This key cannot use that number.", "forbidden");
  const ids = [...new Set(input.groupIds)];
  if (!ids.length) throw new HttpError(422, "Pick at least one group.", "invalid");
  if (!input.sendAt.length) throw new HttpError(422, "Pick when to send it.", "invalid");
  if (ids.length * input.sendAt.length > MAX_POSTS_PER_REQUEST) throw new HttpError(422, `That would create more than ${MAX_POSTS_PER_REQUEST} posts at once. Plan a shorter period or fewer groups.`, "invalid");
  const body = input.body ?? "";
  await validateContent(input.kind, body, input.mediaId, input.pollOptions, input.schedule);
  const pollOptions = input.kind === "poll" ? cleanPollOptions(input.pollOptions) : [];
  const gs = input.schedule ? await checkGroupsForSchedule(ids, input.accountId) : await db().select().from(groups).where(and(eq(groups.accountId, input.accountId), inArray(groups.id, ids)));
  if (gs.length !== ids.length) throw new HttpError(422, "Pick groups of this number.", "invalid");
  if (input.schedule) {
    const earliest = Math.min(...input.sendAt.map((d) => d.getTime()));
    if (earliest < Date.now() - 60_000) throw new HttpError(422, "That time has already passed.", "invalid");
  }
  const multi = ids.length * input.sendAt.length > 1;
  const result = await db().transaction(async (tx) => {
    let seriesId: string | null = null;
    if (multi || input.source === "plan" || input.source === "import") {
      const [s] = await tx.insert(series).values({ label: input.label ?? "", source: input.source ?? "plan", rule: input.rule ?? {}, createdBy: user?.id ?? null }).returning({ id: series.id });
      seriesId = s.id;
    }
    const values = input.sendAt.flatMap((at) => ids.map((groupId) => ({
      accountId: input.accountId, groupId, seriesId, kind: input.kind, body, mediaId: input.mediaId ?? null, pollOptions, pollMulti: !!input.pollMulti, linkPreview: input.linkPreview ?? true,
      sendAt: at, status: (input.schedule ? "scheduled" : "draft") as PostStatus, aiDrafted: !!input.aiDrafted, createdBy: user?.id ?? null,
    })));
    const rows = await tx.insert(posts).values(values).returning();
    return { rows, seriesId };
  });
  return result;
}

/** Turn drafts into scheduled posts (the approval step). Posts that cannot be scheduled are reported, not silently skipped. */
export async function schedulePosts(user: AuthUser | null, filter: { ids?: string[]; seriesId?: string }) {
  const rows = filter.ids?.length
    ? await db().select().from(posts).where(inArray(posts.id, filter.ids))
    : filter.seriesId ? await db().select().from(posts).where(eq(posts.seriesId, filter.seriesId)) : [];
  let scheduled = 0;
  const skipped: Array<{ id: string; reason: string }> = [];
  const checked = new Map<string, string>();
  for (const p of rows) {
    if (p.status !== "draft" && p.status !== "failed" && p.status !== "missed" && p.status !== "cancelled") { if (p.status !== "scheduled") skipped.push({ id: p.id, reason: `It is ${p.status}.` }); continue; }
    if (user) await requireAccount(user, p.accountId, "post");
    try {
      if (!p.sendAt) throw new HttpError(422, "No send time.", "invalid");
      if (p.sendAt.getTime() < Date.now() - 60_000) throw new HttpError(422, "That time has already passed. Move it first.", "invalid");
      const key = p.groupId;
      if (!checked.has(key)) { try { await checkGroupsForSchedule([p.groupId], p.accountId); checked.set(key, ""); } catch (e) { checked.set(key, (e as Error).message); } }
      if (checked.get(key)) throw new HttpError(422, checked.get(key)!, "invalid");
      await validateContent(p.kind, p.body, p.mediaId, p.pollOptions, true);
      await db().update(posts).set({ status: "scheduled", error: "" }).where(eq(posts.id, p.id));
      await db().insert(postEvents).values({ postId: p.id, event: "scheduled" });
      scheduled++;
    } catch (e) {
      skipped.push({ id: p.id, reason: (e as Error).message });
    }
  }
  return { scheduled, skipped };
}

export async function cancelPosts(user: AuthUser | null, filter: { ids?: string[]; seriesId?: string }) {
  const rows = filter.ids?.length
    ? await db().select().from(posts).where(inArray(posts.id, filter.ids))
    : filter.seriesId ? await db().select().from(posts).where(eq(posts.seriesId, filter.seriesId)) : [];
  let cancelled = 0;
  for (const p of rows) {
    if (user) await requireAccount(user, p.accountId, "post");
    if (p.status !== "draft" && p.status !== "scheduled") continue;
    await db().update(posts).set({ status: "cancelled" }).where(eq(posts.id, p.id));
    await db().insert(postEvents).values({ postId: p.id, event: "cancelled" });
    cancelled++;
  }
  return { cancelled };
}

export async function movePost(user: AuthUser | null, id: string, sendAt: Date) {
  const [p] = await db().select().from(posts).where(eq(posts.id, id)).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  if (user) await requireAccount(user, p.accountId, "post");
  if (!EDITABLE.includes(p.status)) throw new HttpError(409, "This post can no longer be moved.", "not_editable");
  const revive = p.status === "failed" || p.status === "missed";
  if (revive && sendAt.getTime() < Date.now() - 60_000) throw new HttpError(422, "Pick a time in the future.", "invalid");
  const [u] = await db().update(posts).set({ sendAt, ...(revive ? { status: "scheduled" as PostStatus, error: "" } : {}) }).where(eq(posts.id, id)).returning();
  await db().insert(postEvents).values({ postId: id, event: "moved", detail: sendAt.toISOString() });
  return u;
}

export async function deletePosts(user: AuthUser | null, ids: string[]) {
  const rows = ids.length ? await db().select().from(posts).where(inArray(posts.id, ids)) : [];
  let deleted = 0;
  for (const p of rows) {
    if (user) await requireAccount(user, p.accountId, "post");
    if (p.status === "sending") continue;
    await db().delete(posts).where(eq(posts.id, p.id));
    deleted++;
  }
  return { deleted };
}

export interface PostFilter { accountId?: string; groupId?: string; status?: PostStatus[]; from?: Date; to?: Date; q?: string; seriesId?: string; limit?: number; offset?: number }

export async function listPosts(user: AuthUser | null, apiAccountScope: string[] | null, f: PostFilter) {
  const visible = user ? await visibleAccountIds(user) : apiAccountScope ?? "all";
  if (f.accountId && visible !== "all" && !visible.includes(f.accountId)) throw new HttpError(404, "That number was not found.", "not_found");
  const where = [] as ReturnType<typeof eq>[];
  if (visible !== "all") where.push((visible.length ? inArray(posts.accountId, visible) : sql`false`) as never);
  if (f.accountId) where.push(eq(posts.accountId, f.accountId));
  if (f.groupId) where.push(eq(posts.groupId, f.groupId));
  if (f.seriesId) where.push(eq(posts.seriesId, f.seriesId));
  if (f.status?.length) where.push(inArray(posts.status, f.status));
  if (f.from) where.push(gte(posts.sendAt, f.from));
  if (f.to) where.push(lte(posts.sendAt, f.to));
  if (f.q) where.push(or(ilike(posts.body, `%${f.q}%`), ilike(groups.name, `%${f.q}%`)) as never);
  const rows = await db().select({ p: posts, groupName: groups.name }).from(posts).innerJoin(groups, eq(groups.id, posts.groupId))
    .where(where.length ? and(...where) : undefined).orderBy(f.from || f.to ? asc(posts.sendAt) : desc(posts.createdAt)).limit(Math.min(f.limit ?? 500, 2000)).offset(f.offset ?? 0);
  return rows.map((r) => ({ ...r.p, groupName: r.groupName }));
}

export async function postEventsFor(user: AuthUser, id: string) {
  const [p] = await db().select().from(posts).where(eq(posts.id, id)).limit(1);
  if (!p) throw new HttpError(404, "Post not found.", "not_found");
  await requireAccount(user, p.accountId, "view");
  return db().select().from(postEvents).where(eq(postEvents.postId, id)).orderBy(asc(postEvents.at));
}
