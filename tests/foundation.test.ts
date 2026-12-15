import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, closeDb, freshDb, makeUser, PASSWORD, setupOwner } from "./helpers";

let owner: Awaited<ReturnType<typeof setupOwner>>;
beforeAll(async () => { await freshDb(); owner = await setupOwner(); });
afterAll(async () => { await closeDb(); });

describe("setup and sign-in", () => {
  it("setup is allowed once only", async () => {
    const r = await client().post("/api/setup", { email: "second@example.com", name: "Second", password: PASSWORD });
    expect(r.status).toBe(409);
    expect((await client().get("/api/public-config")).json.needsSetup).toBe(false);
  });
  it("rejects weak passwords and wrong credentials, signs in and out", async () => {
    const c = client();
    expect((await c.post("/api/auth/login", { email: "owner@example.com", password: "nope" })).status).toBe(401);
    const ok = await c.post("/api/auth/login", { email: "OWNER@example.com", password: PASSWORD });
    expect(ok.status).toBe(200);
    expect((await c.get("/api/auth/me")).json.user.role).toBe("owner");
    await c.post("/api/auth/logout");
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });
  it("locks an account after repeated wrong passwords", async () => {
    await owner.put("/api/settings", { changes: { login_max_attempts: 3 } });
    await makeUser(owner, "lock@example.com", "editor");
    const c = client();
    for (let i = 0; i < 3; i++) await c.post("/api/auth/login", { email: "lock@example.com", password: "wrong-password-1" });
    const r = await c.post("/api/auth/login", { email: "lock@example.com", password: PASSWORD });
    expect(r.status).toBe(429);
    const u = (await owner.get("/api/users")).json.users.find((x: any) => x.email === "lock@example.com");
    expect(u.locked).toBe(true);
    await owner.post(`/api/users/${u.id}/unlock`);
    expect((await c.post("/api/auth/login", { email: "lock@example.com", password: PASSWORD })).status).toBe(200);
  });
  it("blocks cookie writes without the request header", async () => {
    const r = await owner.req("POST", "/api/auth/logout", {}, { "x-requested-with": "" });
    expect(r.status).toBe(403);
  });
});

describe("users and roles", () => {
  it("an admin cannot create or change owners or peers; the owner can", async () => {
    const admin = await makeUser(owner, "admin1@example.com", "admin");
    expect((await admin.client.post("/api/users", { email: "x1@example.com", role: "owner" })).status).toBe(403);
    expect((await admin.client.post("/api/users", { email: "x2@example.com", role: "admin" })).status).toBe(403);
    const made = await admin.client.post("/api/users", { email: "x3@example.com", role: "editor" });
    expect(made.status).toBe(201);
    const ownerRow = (await owner.get("/api/users")).json.users.find((u: any) => u.role === "owner");
    expect((await admin.client.patch(`/api/users/${ownerRow.id}`, { active: false })).status).toBe(403);
    expect((await admin.client.post(`/api/users/${ownerRow.id}/reset-password`)).status).toBe(403);
  });
  it("editors and viewers cannot open the user list or settings", async () => {
    const ed = await makeUser(owner, "ed1@example.com", "editor");
    expect((await ed.client.get("/api/users")).status).toBe(403);
    expect((await ed.client.get("/api/settings")).status).toBe(403);
    expect((await ed.client.get("/api/system/status")).status).toBe(403);
  });
  it("new users must change the temporary password first", async () => {
    const r = await owner.post("/api/users", { email: "temp@example.com", role: "viewer" });
    const c = client();
    await c.post("/api/auth/login", { email: "temp@example.com", password: r.json.temporaryPassword });
    expect((await c.get("/api/system/status")).status).toBe(403);
    expect((await c.get("/api/auth/me")).status).toBe(200);
    expect((await c.post("/api/auth/password", { current: r.json.temporaryPassword, next: "short" })).status).toBe(422);
  });
  it("switching a person off ends their sessions; the last owner is protected", async () => {
    const v = await makeUser(owner, "gone@example.com", "viewer");
    expect((await v.client.get("/api/auth/me")).status).toBe(200);
    await owner.patch(`/api/users/${v.id}`, { active: false });
    expect((await v.client.get("/api/auth/me")).status).toBe(401);
    const ownerRow = (await owner.get("/api/users")).json.users.find((u: any) => u.role === "owner");
    expect((await owner.patch(`/api/users/${ownerRow.id}`, { active: false })).status).toBe(403);
    expect((await owner.del(`/api/users/${ownerRow.id}`)).status).toBe(403);
  });
  it("duplicate emails are refused", async () => {
    expect((await owner.post("/api/users", { email: "Owner@Example.com", role: "viewer" })).status).toBe(409);
  });
});

describe("settings", () => {
  it("lists every setting with defaults and never returns secret values", async () => {
    const r = await owner.get("/api/settings");
    expect(r.json.settings.length).toBeGreaterThan(40);
    await owner.put("/api/settings", { changes: { ai_api_key: "sk-secret-value" } });
    const again = (await owner.get("/api/settings")).json.settings.find((s: any) => s.key === "ai_api_key");
    expect(again.hasValue).toBe(true);
    expect(again.value).toBe("");
    expect(JSON.stringify(again)).not.toContain("sk-secret-value");
  });
  it("validates types and ranges and explains the problem", async () => {
    expect((await owner.put("/api/settings", { changes: { daily_limit_default: 0 } })).status).toBe(422);
    expect((await owner.put("/api/settings", { changes: { quiet_start: "25:00" } })).status).toBe(422);
    expect((await owner.put("/api/settings", { changes: { timezone: "Mars/Base" } })).status).toBe(422);
    expect((await owner.put("/api/settings", { changes: { min_gap_seconds: 500, max_gap_seconds: 100 } })).status).toBe(422);
    expect((await owner.put("/api/settings", { changes: { nonsense: 1 } })).status).toBe(422);
  });
  it("saves, keeps history, resets and keeps a blank secret unchanged", async () => {
    expect((await owner.put("/api/settings", { changes: { daily_limit_default: 12 } })).json.changed).toEqual(["daily_limit_default"]);
    expect((await owner.put("/api/settings", { changes: { daily_limit_default: 12 } })).json.changed).toEqual([]);
    const h = (await owner.get("/api/settings/history?key=daily_limit_default")).json.history;
    expect(h[0]).toMatchObject({ oldValue: "20", newValue: "12" });
    await owner.put("/api/settings", { changes: { ai_api_key: "" } });
    expect((await owner.get("/api/settings")).json.settings.find((s: any) => s.key === "ai_api_key").hasValue).toBe(true);
    await owner.put("/api/settings", { changes: { ai_api_key: "" }, clear: ["ai_api_key"] });
    expect((await owner.get("/api/settings")).json.settings.find((s: any) => s.key === "ai_api_key").hasValue).toBe(false);
    await owner.post("/api/settings/reset", { key: "daily_limit_default" });
    expect((await owner.get("/api/settings")).json.settings.find((s: any) => s.key === "daily_limit_default").value).toBe(20);
  });
  it("records changes in the audit log without secret values", async () => {
    await owner.put("/api/settings", { changes: { ai_api_key: "sk-another-secret" } });
    const a = (await owner.get("/api/system/audit?q=settings")).json.entries;
    expect(a.length).toBeGreaterThan(0);
    expect(JSON.stringify(a)).not.toContain("sk-another-secret");
  });
});

describe("system", () => {
  it("health is public; status shows counts and the worker as not running", async () => {
    const h = await client().get("/api/health");
    expect(h.json).toMatchObject({ ok: true, db: true, worker: false });
    const s = (await owner.get("/api/system/status")).json;
    expect(s.users).toBeGreaterThan(3);
    expect(s.worker.running).toBe(false);
  });
  it("the kill switch toggles the setting", async () => {
    await owner.post("/api/system/kill-switch", { on: true });
    expect((await owner.get("/api/settings")).json.settings.find((s: any) => s.key === "kill_switch").value).toBe(true);
    await owner.post("/api/system/kill-switch", { on: false });
  });
});
