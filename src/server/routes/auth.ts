import { count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { audit } from "../audit";
import { checkCredentials, createSession, destroySession, dropUserSessions, requireUser, throttleLogin } from "../auth";
import { hashPassword, verifyPassword } from "../crypto";
import { db } from "../db";
import { users } from "../db/schema";
import { body, HttpError, type Env } from "../http";
import { getSetting } from "../settings";

export const authRoutes = new Hono<Env>();

const email = z.string().trim().toLowerCase().email("enter a valid email address").max(200);

export async function checkPasswordRules(password: string) {
  const min = await getSetting<number>("password_min_length");
  if (password.length < min) throw new HttpError(422, `Passwords need at least ${min} characters.`, "weak_password");
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) throw new HttpError(422, "Use letters and at least one number in the password.", "weak_password");
}

authRoutes.get("/public-config", async (c) => {
  const [{ n }] = await db().select({ n: count() }).from(users);
  return c.json({ appName: await getSetting("app_name"), needsSetup: n === 0, timezone: await getSetting("timezone") });
});

/** First run: create the owner. Refused as soon as any user exists. */
authRoutes.post("/setup", async (c) => {
  const input = await body(c, z.object({ email, name: z.string().trim().min(1).max(100), password: z.string().min(1).max(200) }));
  await checkPasswordRules(input.password);
  const made = await db().transaction(async (tx) => {
    const [{ n }] = await tx.select({ n: count() }).from(users);
    if (n > 0) throw new HttpError(409, "Setup was already completed.", "already_setup");
    const [u] = await tx.insert(users).values({ email: input.email, name: input.name, passwordHash: hashPassword(input.password), role: "owner" }).returning();
    return u;
  });
  c.set("user", { id: made.id, email: made.email, name: made.name, role: "owner", mustChangePassword: false });
  await createSession(c, made.id);
  await audit(c, "setup.owner_created", made.email);
  return c.json({ ok: true });
});

authRoutes.post("/auth/login", async (c) => {
  throttleLogin(c.get("ip"));
  const input = await body(c, z.object({ email: z.string().trim().max(200), password: z.string().max(200) }));
  try {
    const u = await checkCredentials(input.email, input.password);
    await createSession(c, u.id);
    await audit(c, "auth.login", u.email, {}, { id: u.id, email: u.email });
    return c.json({ user: u });
  } catch (e) {
    if (e instanceof HttpError) await audit(c, "auth.login_failed", input.email.toLowerCase().slice(0, 200), { reason: e.code });
    throw e;
  }
});

authRoutes.post("/auth/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

authRoutes.get("/auth/me", requireUser, async (c) => c.json({ user: c.get("user") }));

authRoutes.post("/auth/password", async (c) => {
  const u = c.get("user");
  if (!u) throw new HttpError(401, "Sign in to continue.", "unauthenticated");
  const input = await body(c, z.object({ current: z.string().max(200), next: z.string().max(200) }));
  const [row] = await db().select().from(users).where(eq(users.id, u.id)).limit(1);
  if (!row || !verifyPassword(input.current, row.passwordHash)) throw new HttpError(403, "The current password is not right.", "bad_credentials");
  if (input.next === input.current) throw new HttpError(422, "Choose a different password.", "weak_password");
  await checkPasswordRules(input.next);
  await db().update(users).set({ passwordHash: hashPassword(input.next), mustChangePassword: false }).where(eq(users.id, u.id));
  await dropUserSessions(u.id);
  await createSession(c, u.id);
  await audit(c, "auth.password_changed", u.email);
  return c.json({ ok: true });
});
