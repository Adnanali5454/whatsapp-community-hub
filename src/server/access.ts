import { and, eq, or } from "drizzle-orm";
import { db } from "./db";
import { accountMembers, accounts } from "./db/schema";
import { HttpError, atLeast, type AuthUser } from "./http";

export type Access = "manage" | "post" | "view";
const RANK: Record<Access, number> = { view: 1, post: 2, manage: 3 };

/**
 * What this person may do with a number. Owners and admins manage every number. Anyone else manages numbers they linked themselves, and has
 * whatever access they were given as a member (manage, post or view). Viewers never get more than "view" even if listed with more.
 */
export async function accountAccess(user: AuthUser, accountId: string): Promise<Access | null> {
  if (atLeast(user, "admin")) return "manage";
  const [a] = await db().select({ ownerId: accounts.ownerId }).from(accounts).where(eq(accounts.id, accountId)).limit(1);
  if (!a) return null;
  let access: Access | null = a.ownerId === user.id ? "manage" : null;
  if (!access) {
    const [m] = await db().select({ access: accountMembers.access }).from(accountMembers).where(and(eq(accountMembers.accountId, accountId), eq(accountMembers.userId, user.id))).limit(1);
    access = m?.access ?? null;
  }
  if (access && user.role === "viewer") return "view";
  return access;
}

export async function requireAccount(user: AuthUser, accountId: string, min: Access): Promise<typeof accounts.$inferSelect> {
  const [a] = await db().select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
  if (!a) throw new HttpError(404, "That number was not found.", "not_found");
  const access = await accountAccess(user, accountId);
  if (!access) throw new HttpError(404, "That number was not found.", "not_found"); // do not reveal other people's numbers
  if (RANK[access] < RANK[min]) throw new HttpError(403, min === "manage" ? "You can use this number but not manage it." : "You can only view this number.", "forbidden");
  return a;
}

/** The ids of numbers this person can see, or "all". */
export async function visibleAccountIds(user: AuthUser): Promise<string[] | "all"> {
  if (atLeast(user, "admin")) return "all";
  const rows = await db().select({ id: accounts.id }).from(accounts).leftJoin(accountMembers, and(eq(accountMembers.accountId, accounts.id), eq(accountMembers.userId, user.id)))
    .where(or(eq(accounts.ownerId, user.id), eq(accountMembers.userId, user.id)));
  return rows.map((r) => r.id);
}
