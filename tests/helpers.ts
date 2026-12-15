import path from "node:path";
import { sql } from "drizzle-orm";
import { createApp } from "../src/server/app";
import { closeDb, db } from "../src/server/db";
import { runMigrations } from "../src/server/db/migrate";
import { invalidateSettings } from "../src/server/settings";

/** A clean database with every migration applied. */
export async function freshDb() {
  await db().execute(sql`drop schema if exists public cascade`);
  await db().execute(sql`drop schema if exists drizzle cascade`);
  await db().execute(sql`create schema public`);
  await runMigrations(path.resolve(__dirname, "../drizzle"));
  invalidateSettings();
}
export { closeDb };

export interface Client {
  cookie: string;
  req(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: any }>;
  get(url: string): Promise<{ status: number; json: any }>;
  post(url: string, body?: unknown): Promise<{ status: number; json: any }>;
  put(url: string, body?: unknown): Promise<{ status: number; json: any }>;
  patch(url: string, body?: unknown): Promise<{ status: number; json: any }>;
  del(url: string): Promise<{ status: number; json: any }>;
}

const app = createApp("/nonexistent");

export function client(opts: { cookie?: string; apiKey?: string } = {}): Client {
  const c: Client = {
    cookie: opts.cookie ?? "",
    async req(method, url, body, headers = {}) {
      const h: Record<string, string> = { "x-requested-with": "hub", ...headers };
      if (body !== undefined) h["content-type"] = "application/json";
      if (c.cookie) h.cookie = c.cookie;
      if (opts.apiKey) h.authorization = `Bearer ${opts.apiKey}`;
      const res = await app.request(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      const set = res.headers.get("set-cookie");
      if (set) { const m = /hub_session=([^;]*)/.exec(set); if (m) c.cookie = m[1] ? `hub_session=${m[1]}` : ""; }
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = text; }
      return { status: res.status, json };
    },
    get: (u) => c.req("GET", u), post: (u, b) => c.req("POST", u, b ?? {}), put: (u, b) => c.req("PUT", u, b ?? {}), patch: (u, b) => c.req("PATCH", u, b ?? {}), del: (u) => c.req("DELETE", u),
  };
  return c;
}

export const PASSWORD = "Correct-horse-battery-9";

/** Run first-time setup and return a signed-in owner client. */
export async function setupOwner(email = "owner@example.com") {
  const c = client();
  const r = await c.post("/api/setup", { email, name: "Owner", password: PASSWORD });
  if (r.status !== 200) throw new Error(`setup failed: ${JSON.stringify(r.json)}`);
  return c;
}

/** Create a user as `by` and return a client signed in as them (after the forced password change). */
export async function makeUser(by: Client, email: string, role: "admin" | "editor" | "viewer") {
  const r = await by.post("/api/users", { email, name: email.split("@")[0], role });
  if (r.status !== 201) throw new Error(`create user failed: ${JSON.stringify(r.json)}`);
  const c = client();
  const l = await c.post("/api/auth/login", { email, password: r.json.temporaryPassword });
  if (l.status !== 200) throw new Error(`login failed: ${JSON.stringify(l.json)}`);
  const p = await c.post("/api/auth/password", { current: r.json.temporaryPassword, next: PASSWORD });
  if (p.status !== 200) throw new Error(`password change failed: ${JSON.stringify(p.json)}`);
  return { client: c, id: r.json.user.id as string };
}
