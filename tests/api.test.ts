import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "../src/server/db";
import { accounts, groups, posts, webhookDeliveries } from "../src/server/db/schema";
import { deliverWebhooks, signBody } from "../src/worker/webhooks";
import { decrypt } from "../src/server/crypto";
import { webhooks } from "../src/server/db/schema";
import { client, closeDb, freshDb, makeUser, setupOwner, type Client } from "./helpers";

let owner: Client, ed: Client, edId: string, other: Client, viewer: Client, viewerId: string;
let accId: string, g1: string, g2: string, gOff: string, gAlone: string;
const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

beforeAll(async () => {
  await freshDb();
  owner = await setupOwner();
  const e = await makeUser(owner, "editor@example.com", "editor"); ed = e.client; edId = e.id;
  other = (await makeUser(owner, "other@example.com", "editor")).client;
  const v = await makeUser(owner, "viewer@example.com", "viewer"); viewer = v.client; viewerId = v.id;
  const a = await ed.post("/api/accounts", { label: "Events phone" });
  accId = a.json.account.id;
  const ins = async (name: string, over: Partial<typeof groups.$inferInsert> = {}) => (await db().insert(groups).values({ accountId: accId, jid: `${name}@g.us`, name, size: 30, postingEnabled: true, iAmAdmin: true, ...over }).returning())[0].id;
  g1 = await ins("Announcements"); g2 = await ins("General"); gOff = await ins("Off", { postingEnabled: false }); gAlone = await ins("Alone", { size: 1 });
  await db().update(accounts).set({ status: "connected", phone: "919800000001", linkedAt: new Date() }).where(eq(accounts.id, accId));
});
afterAll(async () => { await closeDb(); });

describe("numbers and access", () => {
  it("a person sees only their own numbers; admins see all; others get 404", async () => {
    expect((await ed.get("/api/accounts")).json.accounts).toHaveLength(1);
    expect((await other.get("/api/accounts")).json.accounts).toHaveLength(0);
    expect((await owner.get("/api/accounts")).json.accounts).toHaveLength(1);
    expect((await other.get(`/api/accounts/${accId}`)).status).toBe(404);
    expect((await other.get(`/api/accounts/${accId}/groups`)).status).toBe(404);
  });
  it("never returns the stored login, and shows the QR only to managers", async () => {
    await db().update(accounts).set({ qr: "2@QRDATA", status: "waiting_scan" }).where(eq(accounts.id, accId));
    const r = await ed.get(`/api/accounts/${accId}/status`);
    expect(r.json.account.qr).toBe("2@QRDATA");
    expect(JSON.stringify(r.json)).not.toMatch(/session|creds/i);
    await ed.put(`/api/accounts/${accId}/members`, { members: [{ userId: viewerId, access: "view" }] });
    const v = await viewer.get(`/api/accounts/${accId}/status`);
    expect(v.json.account.access).toBe("view");
    expect(v.json.account.qr).toBeUndefined();
    await db().update(accounts).set({ qr: "", status: "connected" }).where(eq(accounts.id, accId));
  });
  it("link, unlink, pause, resume, test and refresh behave and are audited", async () => {
    expect((await ed.post(`/api/accounts/${accId}/link`, { method: "phone", phone: "12" })).status).toBe(422);
    expect((await ed.post(`/api/accounts/${accId}/link`, { method: "phone", phone: "+91 98123 45678" })).status).toBe(200);
    let a = (await db().select().from(accounts).where(eq(accounts.id, accId)))[0];
    expect(a).toMatchObject({ wantConnected: true, pairPhone: "919812345678" });
    await ed.post(`/api/accounts/${accId}/pause`);
    expect((await db().select().from(accounts).where(eq(accounts.id, accId)))[0].paused).toBe(true);
    await db().update(accounts).set({ errorStreak: 2 }).where(eq(accounts.id, accId));
    await ed.post(`/api/accounts/${accId}/resume`);
    a = (await db().select().from(accounts).where(eq(accounts.id, accId)))[0];
    expect(a).toMatchObject({ paused: false, errorStreak: 0 });
    expect((await ed.post(`/api/accounts/${accId}/test`)).status).toBe(200);
    expect((await viewer.post(`/api/accounts/${accId}/pause`)).status).toBe(403);
    await ed.post(`/api/accounts/${accId}/unlink`);
    await db().update(accounts).set({ wantConnected: true, status: "connected" }).where(eq(accounts.id, accId));
    const audit = (await owner.get("/api/system/audit?action=account")).json.entries.map((x: any) => x.action);
    expect(audit).toEqual(expect.arrayContaining(["account.link", "account.pause", "account.resume", "account.unlink"]));
  });
  it("a viewer cannot create numbers or posts", async () => {
    expect((await viewer.post("/api/accounts", { label: "x" })).status).toBe(403);
    expect((await viewer.post("/api/posts", { accountId: accId, groupIds: [g1], body: "hi", sendAt: future(2) })).status).toBe(403);
  });
  it("group settings: only managers switch posting; tags are saved; bulk works", async () => {
    expect((await other.patch(`/api/groups/${g1}`, { postingEnabled: false })).status).toBe(404);
    expect((await ed.patch(`/api/groups/${g2}`, { tags: ["events", "events", "city"] })).json.group.tags).toEqual(["events", "city"]);
    expect((await ed.post("/api/groups/bulk", { accountId: accId, ids: [gOff], postingEnabled: true })).json.updated).toBe(1);
    await ed.post("/api/groups/bulk", { accountId: accId, ids: [gOff], postingEnabled: false });
  });
});

describe("posts", () => {
  it("creates a draft, edits it, schedules it, and refuses groups that cannot receive posts", async () => {
    const d = await ed.post("/api/posts", { accountId: accId, groupIds: [g1], body: "Draft text", sendAt: future(3) });
    expect(d.status).toBe(201);
    const id = d.json.posts[0].id;
    expect(d.json.posts[0].status).toBe("draft");
    expect((await ed.patch(`/api/posts/${id}`, { body: "Edited text" })).json.post.body).toBe("Edited text");
    expect((await ed.post(`/api/posts/${id}/schedule`)).status).toBe(200);
    expect((await ed.get(`/api/posts/${id}`)).json.post.status).toBe("scheduled");
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [gOff], body: "x", sendAt: future(3), schedule: true })).json.error).toContain("switched off");
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [gAlone], body: "x", sendAt: future(3), schedule: true })).json.error).toContain("no other member");
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [g1], body: "x", sendAt: new Date(Date.now() - 3_600_000).toISOString(), schedule: true })).json.error).toContain("already passed");
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [g1], body: "", sendAt: future(3), schedule: true })).json.error).toContain("Write the message");
    expect((await other.post("/api/posts", { accountId: accId, groupIds: [g1], body: "x", sendAt: future(3) })).status).toBe(404);
  });
  it("moves, cancels, duplicates and deletes; sent posts are locked", async () => {
    const d = await ed.post("/api/posts", { accountId: accId, groupIds: [g1], body: "Movable", sendAt: future(5), schedule: true });
    const id = d.json.posts[0].id;
    const to = future(30);
    expect(new Date((await ed.post(`/api/posts/${id}/move`, { sendAt: to })).json.post.sendAt).toISOString()).toBe(to);
    expect((await ed.post(`/api/posts/${id}/duplicate`)).status).toBe(201);
    expect((await ed.post(`/api/posts/${id}/cancel`)).status).toBe(200);
    expect((await ed.post(`/api/posts/${id}/cancel`)).status).toBe(409);
    await db().update(posts).set({ status: "sent" }).where(eq(posts.id, id));
    expect((await ed.patch(`/api/posts/${id}`, { body: "nope" })).status).toBe(409);
    expect((await ed.post(`/api/posts/${id}/move`, { sendAt: to })).status).toBe(409);
  });
  it("a failed or missed post becomes scheduled again when moved to the future", async () => {
    const d = await ed.post("/api/posts", { accountId: accId, groupIds: [g2], body: "Missed one", sendAt: future(5), schedule: true });
    const id = d.json.posts[0].id;
    await db().update(posts).set({ status: "missed", error: "late" }).where(eq(posts.id, id));
    const m = await ed.post(`/api/posts/${id}/move`, { sendAt: future(10) });
    expect(m.json.post).toMatchObject({ status: "scheduled", error: "" });
  });
  it("polls need 2 to 12 options; media must match its kind", async () => {
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [g1], kind: "poll", body: "Which day?", pollOptions: ["Mon"], sendAt: future(4) })).status).toBe(422);
    const ok = await ed.post("/api/posts", { accountId: accId, groupIds: [g1], kind: "poll", body: "Which day?", pollOptions: ["Mon", "Tue", "Mon"], sendAt: future(4), schedule: true });
    expect(ok.json.posts[0].pollOptions).toEqual(["Mon", "Tue"]);
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [g1], kind: "image", body: "cap", sendAt: future(4), schedule: true })).json.error).toContain("Add the file");
  });
  it("lists by range, status and search", async () => {
    const from = new Date(Date.now() - 86_400_000).toISOString(), to = new Date(Date.now() + 60 * 86_400_000).toISOString();
    const all = (await ed.get(`/api/posts?account=${accId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).json.posts;
    expect(all.length).toBeGreaterThan(3);
    expect(all.every((p: any) => p.groupName)).toBe(true);
    expect((await ed.get("/api/posts?status=cancelled")).json.posts.every((p: any) => p.status === "cancelled")).toBe(true);
    expect((await ed.get("/api/posts?q=Movable")).json.posts.length).toBeGreaterThan(0);
    expect((await other.get("/api/posts")).json.posts).toHaveLength(0);
  });
});

describe("planner and import", () => {
  it("plans 50 days at one post a day, in the platform time zone, as one series", async () => {
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const r = await ed.post("/api/posts/plan", { accountId: accId, groupIds: [g2], schedule: false, body: "Daily tip", rule: { start: day, days: 50, weekdays: [true, true, true, true, true, true, true], times: ["10:00"] } });
    expect(r.status).toBe(201);
    expect(r.json.created).toBe(50);
    const list = (await ed.get(`/api/posts?series=${r.json.seriesId}&limit=100`)).json.posts;
    expect(list).toHaveLength(50);
    expect(list.every((p: any) => p.status === "draft")).toBe(true);
    expect(new Date(list[0].sendAt).toISOString().slice(11, 16)).toBe("04:30"); // 10:00 IST
    // approve the whole series, then cancel it
    const s = await ed.post(`/api/posts/series/${r.json.seriesId}/schedule`);
    expect(s.json.scheduled).toBe(50);
    expect((await ed.post(`/api/posts/series/${r.json.seriesId}/cancel`)).json.cancelled).toBe(50);
  });
  it("refuses plans that are too big or empty", async () => {
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const all = [true, true, true, true, true, true, true];
    expect((await ed.post("/api/posts/plan", { accountId: accId, groupIds: [g1, g2], body: "x", rule: { start: day, days: 200, weekdays: all, times: ["09:00", "12:00", "15:00"] } })).json.error).toContain("more than 400");
    expect((await ed.post("/api/posts/plan", { accountId: accId, groupIds: [g1], body: "x", rule: { start: day, days: 3, weekdays: [false, false, false, false, false, false, false], times: ["09:00"] } })).json.error).toContain("no days");
  });
  it("imports rows, creating the good ones and listing the bad ones", async () => {
    const r = await ed.post("/api/posts/import", { accountId: accId, schedule: true, rows: [
      { date: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), time: "09:30", group: "announcements", body: "From a sheet" },
      { date: "garbage", group: "General", body: "bad date" },
      { sendAt: future(5), group: "Nope", body: "bad group" },
      { sendAt: future(5), group: "Off", body: "switched off" },
      { sendAt: future(5), group: "Alone", body: "alone" },
      { sendAt: future(6), group: "General", kind: "poll", pollOptions: ["A", "B"], body: "Poll from sheet" },
    ] });
    expect(r.json.created).toBe(2);
    expect(r.json.errors).toHaveLength(4);
  });
});

describe("media, templates and AI", () => {
  it("uploads allowed files, refuses bad types and big files, and serves them back", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const form = new FormData();
    form.append("file", new File([png], "pic.png", { type: "image/png" }));
    const app = (await import("../src/server/app")).createApp("/none");
    const up = await app.request("/api/media", { method: "POST", headers: { cookie: ed.cookie, "x-requested-with": "hub" }, body: form });
    expect(up.status).toBe(201);
    const m = (await up.json()).media;
    const got = await app.request(`/api/media/${m.id}`, { headers: { cookie: ed.cookie } });
    expect(got.headers.get("content-type")).toBe("image/png");
    const bad = new FormData(); bad.append("file", new File(["x"], "a.exe", { type: "application/x-msdownload" }));
    expect((await app.request("/api/media", { method: "POST", headers: { cookie: ed.cookie, "x-requested-with": "hub" }, body: bad })).status).toBe(422);
    await owner.put("/api/settings", { changes: { max_upload_mb: 1 } });
    const big = new FormData(); big.append("file", new File([new Uint8Array(1_100_000)], "big.png", { type: "image/png" }));
    expect((await app.request("/api/media", { method: "POST", headers: { cookie: ed.cookie, "x-requested-with": "hub" }, body: big })).status).toBe(413);
    await owner.put("/api/settings", { changes: { max_upload_mb: 16 } });
    // an image post uses it; a document post with an image is refused
    const ok = await ed.post("/api/posts", { accountId: accId, groupIds: [g1], kind: "image", body: "caption", mediaId: m.id, sendAt: future(8), schedule: true });
    expect(ok.status).toBe(201);
    expect((await ed.post("/api/posts", { accountId: accId, groupIds: [g1], kind: "document", mediaId: m.id, sendAt: future(8), schedule: true })).status).toBe(422);
  });
  it("templates are private unless shared", async () => {
    const t = await ed.post("/api/templates", { title: "Weekly tip", body: "Hello" });
    expect(t.status).toBe(201);
    expect((await other.get("/api/templates")).json.templates).toHaveLength(0);
    await ed.put(`/api/templates/${t.json.template.id}`, { title: "Weekly tip", body: "Hello", shared: true });
    expect((await other.get("/api/templates")).json.templates).toHaveLength(1);
    expect((await other.del(`/api/templates/${t.json.template.id}`)).status).toBe(403);
  });
  it("AI drafting needs to be switched on, then returns drafts, honours the quota and never leaks the key", async () => {
    expect((await ed.post("/api/ai/draft", { brief: "A community of event organisers who like practical tips.", count: 3 })).status).toBe(503);
    await owner.put("/api/settings", { changes: { ai_enabled: true, ai_api_key: "sk-test-123456", ai_daily_limit_per_user: 2 } });
    const calls: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: any) => {
      calls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(Array.from({ length: 10 }, (_x, i) => `Post ${i} — hi`)) } }], model: "stub" }), { status: 200 });
    });
    const r = await ed.post("/api/ai/draft", { brief: "A community of event organisers who like practical tips.", count: 12 });
    expect(r.json.drafts).toHaveLength(12);
    expect(r.json.drafts[0]).not.toContain("—");
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain("editor@example.com");
    expect((await ed.post("/api/ai/variations", { text: "Join us on Friday for the demo", count: 2 })).status).toBe(200);
    expect((await ed.post("/api/ai/variations", { text: "Join us on Friday for the demo", count: 2 })).status).toBe(429);
    vi.unstubAllGlobals();
    expect((await owner.get("/api/settings")).json.settings.find((s: any) => s.key === "ai_api_key").value).toBe("");
  });
});

describe("analytics", () => {
  it("summarises posts, scopes to the person's numbers, and validates input", async () => {
    await db().update(posts).set({ status: "sent", sentAt: new Date(), delivery: "Read", reactions: 3, replies: 1 }).where(eq(posts.groupId, g2));
    const o = (await ed.get(`/api/analytics/overview?days=30&account=${accId}`)).json;
    expect(o.kpis.sent).toBeGreaterThan(0);
    expect(o.kpis.read).toBe(o.kpis.sent);
    expect(o.perDay).toHaveLength(30);
    expect(o.funnel[0].step).toBe("Sent");
    expect(o.numbers).toHaveLength(1);
    expect((await other.get("/api/analytics/overview?days=30")).json.kpis.sent).toBe(0);
    expect((await other.get(`/api/analytics/overview?account=${accId}`)).status).toBe(404);
    expect((await ed.get("/api/analytics/overview?days=9999")).status).toBe(422);
    expect((await viewer.get("/api/analytics/overview")).status).toBe(200);
    const h = (await ed.get("/api/analytics/heatmap?days=30")).json;
    expect(Array.isArray(h.cells)).toBe(true);
    expect((await ed.get("/api/analytics/groups?days=30")).json.groups.length).toBe(4);
    expect((await ed.get("/api/analytics/top-posts?days=30&limit=3")).json.posts.length).toBeGreaterThan(0);
    expect((await ed.get("/api/analytics/audience?days=30")).status).toBe(200);
  });
});

describe("public API and keys", () => {
  let key = "", draftKey = "";
  it("only admins create keys; the key is shown once and stored hashed", async () => {
    expect((await ed.post("/api/api-keys", { name: "x" })).status).toBe(403);
    const k = await owner.post("/api/api-keys", { name: "Zapier", scopes: ["posts:read", "posts:write", "posts:schedule", "groups:read", "accounts:read"] });
    key = k.json.key;
    expect(key).toMatch(/^ch_/);
    expect(JSON.stringify((await owner.get("/api/api-keys")).json)).not.toContain(key);
    draftKey = (await owner.post("/api/api-keys", { name: "Drafts only", scopes: ["posts:write", "groups:read"] })).json.key;
  });
  it("rejects missing and wrong keys, and honours the master switch", async () => {
    expect((await client().get("/api/v1/accounts")).status).toBe(401);
    expect((await client({ apiKey: "ch_wrong" }).get("/api/v1/accounts")).status).toBe(401);
    await owner.put("/api/settings", { changes: { public_api_enabled: false } });
    expect((await client({ apiKey: key }).get("/api/v1/accounts")).status).toBe(503);
    await owner.put("/api/settings", { changes: { public_api_enabled: true } });
  });
  it("creates drafts, schedules with the right scope, and reads posts", async () => {
    const api = client({ apiKey: key }), drafts = client({ apiKey: draftKey });
    expect((await api.get("/api/v1/accounts")).json.accounts[0].id).toBe(accId);
    const groupsList = (await api.get(`/api/v1/groups?account=${accId}&enabled=true`)).json.groups;
    expect(groupsList.map((g: any) => g.name)).toContain("Announcements");
    const made = await drafts.post("/api/v1/posts", { account: accId, group: g1, body: "From the API", sendAt: future(6) });
    expect(made.status).toBe(201);
    expect(made.json.posts[0].status).toBe("draft");
    expect((await drafts.post("/api/v1/posts", { account: accId, group: g1, body: "Try to schedule", sendAt: future(6), schedule: true })).status).toBe(403);
    expect((await drafts.post(`/api/v1/posts/${made.json.posts[0].id}/schedule`)).status).toBe(403);
    expect((await api.post(`/api/v1/posts/${made.json.posts[0].id}/schedule`)).status).toBe(200);
    expect((await api.get(`/api/v1/posts/${made.json.posts[0].id}`)).json.post.status).toBe("scheduled");
    expect((await api.post("/api/v1/posts", { account: accId, groups: [g1, g2], body: "Both", sendAt: [future(7), future(8)], schedule: true })).json.posts).toHaveLength(4);
    expect(((await client().get("/api/v1/openapi.json")).json).paths["/posts"]).toBeTruthy();
  });
  it("a key limited to other numbers cannot see this one", async () => {
    const other2 = await ed.post("/api/accounts", { label: "Second" });
    const k = (await owner.post("/api/api-keys", { name: "Scoped", scopes: ["posts:read", "accounts:read"], accountIds: [other2.json.account.id] })).json.key;
    const api = client({ apiKey: k });
    expect((await api.get("/api/v1/accounts")).json.accounts).toHaveLength(1);
    expect((await api.get(`/api/v1/posts?account=${accId}`)).status).toBe(404);
  });
  it("revoked keys stop working and the use is audited", async () => {
    const id = (await owner.get("/api/api-keys")).json.keys.find((k: any) => k.name === "Zapier").id;
    await owner.post(`/api/api-keys/${id}/revoke`);
    expect((await client({ apiKey: key }).get("/api/v1/accounts")).status).toBe(401);
    expect((await owner.get("/api/system/audit?action=api")).json.entries.length).toBeGreaterThan(0);
  });
});

describe("webhooks", () => {
  it("blocks private addresses, signs deliveries, retries with back-off and marks failures", async () => {
    expect((await owner.post("/api/webhooks", { name: "local", url: "http://127.0.0.1:9/hook" })).status).toBe(422);
    const created = await owner.post("/api/webhooks", { name: "Receiver", url: "https://93.184.216.34/hook", events: ["post.sent", "webhook.test"] });
    expect(created.status).toBe(201);
    const secret = created.json.secret;
    const id = created.json.webhook.id;
    await owner.post(`/api/webhooks/${id}/test`);
    const seen: any[] = [];
    const ok = (async (_u: string, init: any) => { seen.push({ headers: init.headers, body: init.body }); return new Response("ok", { status: 200 }); }) as unknown as typeof fetch;
    expect(await deliverWebhooks(new Date(Date.now() + 2000), ok)).toBe(1);
    expect(seen[0].headers["x-hub-event"]).toBe("webhook.test");
    expect(seen[0].headers["x-hub-signature"]).toBe(signBody(secret, seen[0].body));
    expect(decrypt((await db().select().from(webhooks).where(eq(webhooks.id, id)))[0].secret)).toBe(secret);
    await owner.put("/api/settings", { changes: { webhook_max_attempts: 2 } });
    await owner.post(`/api/webhooks/${id}/test`);
    const bad = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    await deliverWebhooks(new Date(Date.now() + 2000), bad);
    let d = (await db().select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, id))).find((x) => x.status !== "delivered")!;
    expect(d).toMatchObject({ status: "pending", attempts: 1, lastCode: 500 });
    await deliverWebhooks(new Date(Date.now() + 3_600_000), bad);
    d = (await db().select().from(webhookDeliveries).where(eq(webhookDeliveries.id, d.id)))[0];
    expect(d.status).toBe("failed");
    expect((await owner.post(`/api/webhooks/deliveries/${d.id}/retry`)).status).toBe(200);
    expect(JSON.stringify((await owner.get("/api/webhooks")).json)).not.toContain(secret);
  });
});

describe("removing a person and a number", () => {
  it("deleting a number removes its groups and posts", async () => {
    const a = await ed.post("/api/accounts", { label: "Temp" });
    const id = a.json.account.id;
    await db().insert(groups).values({ accountId: id, jid: "t@g.us", name: "T", size: 5, postingEnabled: true });
    expect((await ed.del(`/api/accounts/${id}`)).status).toBe(200);
    expect(await db().select().from(groups).where(eq(groups.accountId, id))).toHaveLength(0);
    expect((await other.del(`/api/accounts/${accId}`)).status).toBe(404);
  });
});
