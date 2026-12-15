import type { Context } from "hono";
import type { ZodType } from "zod";
import type { Role } from "./db/schema";

export interface AuthUser { id: string; email: string; name: string; role: Role; mustChangePassword: boolean }
export type Env = { Variables: { user: AuthUser | null; apiKey: { id: string; scopes: string[]; name: string; accountIds: string[] } | null; ip: string } };
export type Ctx = Context<Env>;

export class HttpError extends Error {
  constructor(public status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 502 | 503, message: string, public code = "error") { super(message); }
}

export async function body<T>(c: Ctx, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw new HttpError(400, "The request body must be JSON.", "bad_json"); }
  const r = schema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new HttpError(422, `${first.path.join(".") || "request"}: ${first.message}`, "invalid");
  }
  return r.data;
}

export function query<T>(c: Ctx, schema: ZodType<T>): T {
  const r = schema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!r.success) throw new HttpError(422, `${r.error.issues[0].path.join(".") || "query"}: ${r.error.issues[0].message}`, "invalid");
  return r.data;
}

export const ROLE_RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const atLeast = (u: AuthUser | null, role: Role) => !!u && ROLE_RANK[u.role] >= ROLE_RANK[role];
