import { and, asc, count, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "../audit";
import { dropUserSessions, requireRole } from "../auth";
import { hashPassword, temporaryPassword } from "../crypto";
import { db } from "../db";
import { accountMembers, users, ROLES, type Role } from "../db/schema";
import { body, HttpError, ROLE_RANK, type Env } from "../http";
import { checkPasswordRules } from "./auth";

export const userRoutes = new Hono<Env>();
userRoutes.use("*", requireRole("admin"));

const email = z.string().trim().toLowerCase().email("enter a valid email address").max(200);
const role = z.enum(ROLES);
const publicUser = (u: typeof users.$inferSelect) => ({ id: u.id, email: u.email, name: u.name, role: u.role, active: u.active, mustChangePassword: u.mustChangePassword, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt, locked: !!u.lockedUntil && u.lockedUntil > new Date() });

/** An admin manages people below their own rank; the owner manages everyone. */
function mayManage(actorRole: Role, target: Role) {
  return actorRole === "owner" || ROLE_RANK[actorRole] > ROLE_RANK[target];
}

async function otherActiveOwners(exceptId: string) {
  const [{ n }] = await db().select({ n: count() }).from(users).where(and(eq(users.role, "owner"), eq(users.active, true), ne(users.id, exceptId)));
  return n;
}

userRoutes.get("/", async (c) => {
  const rows = await db().select().from(users).orderBy(asc(users.createdAt));
  return c.json({ users: rows.map(publicUser) });
});

userRoutes.post("/", async (c) => {
  const actor = c.get("user")!;
  const input = await body(c, z.object({ email, name: z.string().trim().max(100).default(""), role: role.default("editor"), password: z.string().max(200).optional() }));
  if (!mayManage(actor.role, input.role) && !(actor.role === "owner")) throw new HttpError(403, "You can only add people with a lower role than yours.", "forbidden");
  const password = input.password || temporaryPassword();
  if (input.password) await checkPasswordRules(input.password);
  try {
    const [u] = await db().insert(users).values({ email: input.email, name: input.name, role: input.role, passwordHash: hashPassword(password), mustChangePassword: true }).returning();
    await audit(c, "user.create", u.email, { role: u.role });
    return c.json({ user: publicUser(u), temporaryPassword: input.password ? undefined : password }, 201);
  } catch (e) {
    if (/users_email_uq|duplicate key/i.test((e as Error).message + String((e as { cause?: Error }).cause?.message))) throw new HttpError(409, "Someone with that email already exists.", "duplicate");
    throw e;
  }
});

userRoutes.patch("/:id", async (c) => {
  const actor = c.get("user")!;
  const id = c.req.param("id");
  const input = await body(c, z.object({ name: z.string().trim().max(100).optional(), role: role.optional(), active: z.boolean().optional() }));
  const [target] = await db().select().from(users).where(eq(users.id, id)).limit(1);
  if (!target) throw new HttpError(404, "Person not found.", "not_found");
  if (!mayManage(actor.role, target.role) && target.id !== actor.id) throw new HttpError(403, "You cannot change someone with the same or a higher role.", "forbidden");
  if (target.id === actor.id && (input.role !== undefined || input.active !== undefined)) throw new HttpError(403, "You cannot change your own role or switch yourself off.", "forbidden");
  if (input.role && !mayManage(actor.role, input.role)) throw new HttpError(403, "You can only give roles lower than yours.", "forbidden");
  if ((input.role && input.role !== "owner" && target.role === "owner") || input.active === false) {
    if (target.role === "owner" && (await otherActiveOwners(target.id)) === 0) throw new HttpError(409, "There must always be at least one active owner.", "last_owner");
  }
  const [u] = await db().update(users).set({ ...(input.name !== undefined ? { name: input.name } : {}), ...(input.role ? { role: input.role } : {}), ...(input.active !== undefined ? { active: input.active } : {}) }).where(eq(users.id, id)).returning();
  if (input.active === false || (input.role && input.role !== target.role)) await dropUserSessions(id);
  await audit(c, "user.update", u.email, { ...(input.role ? { role: input.role } : {}), ...(input.active !== undefined ? { active: input.active } : {}) });
  return c.json({ user: publicUser(u) });
});

userRoutes.post("/:id/reset-password", async (c) => {
  const actor = c.get("user")!;
  const [target] = await db().select().from(users).where(eq(users.id, c.req.param("id"))).limit(1);
  if (!target) throw new HttpError(404, "Person not found.", "not_found");
  if (!mayManage(actor.role, target.role)) throw new HttpError(403, "You cannot reset the password of someone with the same or a higher role.", "forbidden");
  const password = temporaryPassword();
  await db().update(users).set({ passwordHash: hashPassword(password), mustChangePassword: true, failedLogins: 0, lockedUntil: null }).where(eq(users.id, target.id));
  await dropUserSessions(target.id);
  await audit(c, "user.reset_password", target.email);
  return c.json({ temporaryPassword: password });
});

userRoutes.post("/:id/unlock", async (c) => {
  const [t] = await db().update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, c.req.param("id"))).returning();
  if (!t) throw new HttpError(404, "Person not found.", "not_found");
  await audit(c, "user.unlock", t.email);
  return c.json({ ok: true });
});

userRoutes.delete("/:id", async (c) => {
  const actor = c.get("user")!;
  const [target] = await db().select().from(users).where(eq(users.id, c.req.param("id"))).limit(1);
  if (!target) throw new HttpError(404, "Person not found.", "not_found");
  if (target.id === actor.id) throw new HttpError(403, "You cannot remove yourself.", "forbidden");
  if (!mayManage(actor.role, target.role)) throw new HttpError(403, "You cannot remove someone with the same or a higher role.", "forbidden");
  if (target.role === "owner" && (await otherActiveOwners(target.id)) === 0) throw new HttpError(409, "There must always be at least one active owner.", "last_owner");
  await db().delete(accountMembers).where(eq(accountMembers.userId, target.id));
  await db().delete(users).where(eq(users.id, target.id));
  await audit(c, "user.delete", target.email);
  return c.json({ ok: true });
});

/** Names and emails of active people, for choosing who to share a number with. Editors and above. */
export const directoryRoutes = new Hono<Env>();
directoryRoutes.use("*", requireRole("editor"));
directoryRoutes.get("/", async (c) => {
  const rows = await db().select({ id: users.id, email: users.email, name: users.name, role: users.role }).from(users).where(eq(users.active, true)).orderBy(asc(users.email));
  return c.json({ people: rows });
});
