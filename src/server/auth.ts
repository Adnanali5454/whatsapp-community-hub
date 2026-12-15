import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { randomToken, sha256, verifyPassword } from "./crypto";
import { db } from "./db";
import { apiKeys, sessions, users, type Role } from "./db/schema";
import { HttpError, ROLE_RANK, type AuthUser, type Ctx, type Env } from "./http";
import { getSetting } from "./settings";

export const COOKIE = "hub_session";

/** Real client address: the first X-Forwarded-For entry when behind a proxy, else the socket address. */
export function clientIp(c: Ctx): string {
  const xff = c.req.header("x-forwarded-for");
  return (xff ? xff.split(",")[0].trim() : c.req.header("x-real-ip")) || "";
}

export async function createSession(c: Ctx, userId: string): Promise<void> {
  const token = randomToken(32);
  const hours = await getSetting<number>("session_ttl_hours");
  const expiresAt = new Date(Date.now() + hours * 3_600_000);
  await db().insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt, ip: c.get("ip"), userAgent: (c.req.header("user-agent") ?? "").slice(0, 200) });
  const secure = c.req.header("x-forwarded-proto") === "https" || new URL(c.req.url).protocol === "https:";
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure, path: "/", expires: expiresAt });
}

export async function destroySession(c: Ctx): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) await db().delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  deleteCookie(c, COOKIE, { path: "/" });
}

const toAuthUser = (u: typeof users.$inferSelect): AuthUser => ({ id: u.id, email: u.email, name: u.name, role: u.role, mustChangePassword: u.mustChangePassword });

/** Resolve the signed-in user (cookie) or API key (Authorization: Bearer ch_...) for every request. Never rejects; guards decide. */
export const identify: MiddlewareHandler<Env> = async (c, next) => {
  c.set("user", null);
  c.set("apiKey", null);
  c.set("ip", clientIp(c));
  const bearer = /^Bearer\s+(ch_[A-Za-z0-9_-]+)$/.exec(c.req.header("authorization") ?? "")?.[1];
  if (bearer) {
    const [k] = await db().select().from(apiKeys).where(and(eq(apiKeys.keyHash, sha256(bearer)), isNull(apiKeys.revokedAt))).limit(1);
    if (k) {
      c.set("apiKey", { id: k.id, scopes: k.scopes, name: k.name, accountIds: k.accountIds });
      void db().update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, k.id)).catch(() => {});
    }
    return next();
  }
  const token = getCookie(c, COOKIE);
  if (token) {
    const [row] = await db().select({ s: sessions, u: users }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()))).limit(1);
    if (row && row.u.active) c.set("user", toAuthUser(row.u));
  }
  // cookie-authenticated writes must carry the custom header (a cross-site form cannot add it)
  if (c.get("user") && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("x-requested-with") !== "hub") {
    throw new HttpError(403, "Missing request header.", "csrf");
  }
  return next();
};

export const requireUser: MiddlewareHandler<Env> = async (c, next) => {
  const u = c.get("user");
  if (!u) throw new HttpError(401, "Sign in to continue.", "unauthenticated");
  if (u.mustChangePassword && !c.req.path.startsWith("/api/auth/")) throw new HttpError(403, "Change your password to continue.", "password_change_required");
  return next();
};

export const requireRole = (min: Role): MiddlewareHandler<Env> => async (c, next) => {
  const u = c.get("user");
  if (!u) throw new HttpError(401, "Sign in to continue.", "unauthenticated");
  if (u.mustChangePassword) throw new HttpError(403, "Change your password to continue.", "password_change_required");
  if (ROLE_RANK[u.role] < ROLE_RANK[min]) throw new HttpError(403, "You do not have permission to do this.", "forbidden");
  return next();
};

export const requireScope = (scope: string): MiddlewareHandler<Env> => async (c, next) => {
  const k = c.get("apiKey");
  if (!k) throw new HttpError(401, "Send an API key as Authorization: Bearer ch_...", "unauthenticated");
  if (!(await getSetting<boolean>("public_api_enabled"))) throw new HttpError(503, "The public API is switched off.", "api_off");
  if (!k.scopes.includes(scope) && !k.scopes.includes("*")) throw new HttpError(403, `This key lacks the ${scope} scope.`, "forbidden");
  return next();
};

// ---- login throttling (per address, in memory; the account lock in the database covers distributed guessing)
const attempts = new Map<string, number[]>();
export function throttleLogin(ip: string): void {
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= 20) throw new HttpError(429, "Too many sign-in attempts. Wait a minute.", "rate_limited");
  recent.push(now);
  attempts.set(ip, recent);
}

export async function checkCredentials(email: string, password: string): Promise<AuthUser> {
  const maxAttempts = await getSetting<number>("login_max_attempts");
  const lockMinutes = await getSetting<number>("login_lockout_minutes");
  const [u] = await db().select().from(users).where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`).limit(1);
  const bad = () => new HttpError(401, "Wrong email or password.", "bad_credentials");
  if (!u) { verifyPassword(password, "scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "=="); throw bad(); }
  if (u.lockedUntil && u.lockedUntil > new Date()) throw new HttpError(429, `This account is locked after too many wrong passwords. Try again in ${Math.ceil((u.lockedUntil.getTime() - Date.now()) / 60000)} minutes.`, "locked");
  if (!u.active) throw new HttpError(403, "This account is switched off. Ask an administrator.", "inactive");
  if (!verifyPassword(password, u.passwordHash)) {
    const failed = u.failedLogins + 1;
    await db().update(users).set(failed >= maxAttempts ? { failedLogins: 0, lockedUntil: new Date(Date.now() + lockMinutes * 60000) } : { failedLogins: failed }).where(eq(users.id, u.id));
    throw bad();
  }
  await db().update(users).set({ failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, u.id));
  return toAuthUser(u);
}

export async function dropUserSessions(userId: string) {
  await db().delete(sessions).where(eq(sessions.userId, userId));
}
