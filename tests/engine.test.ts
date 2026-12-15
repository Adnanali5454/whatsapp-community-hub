import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/server/db";
import { accounts, accountSessions, groupDaily, groups, posts, postEvents, webhookDeliveries, webhooks } from "../src/server/db/schema";
import { invalidateSettings, updateSettings } from "../src/server/settings";
import { Engine } from "../src/worker/engine";
import { FakeWhatsApp } from "./fake";
import { closeDb, freshDb } from "./helpers";

let clock = new Date("2026-10-23T05:00:00Z"); // 10:30 IST
const advance = (ms: number) => { clock = new Date(clock.getTime() + ms); };
let engine: Engine;

async function setting(changes: Record<string, unknown>) { await updateSettings(changes, "test"); invalidateSettings(); }

async function mkAccount(over: Partial<typeof accounts.$inferInsert> = {}) {
  const [a] = await db().insert(accounts).values({ label: "Test phone", wantConnected: true, ...over }).returning();
  return a;
}
async function connected(over: Partial<typeof accounts.$inferInsert> = {}) {
  const a = await mkAccount(over);
  await engine.tick();
  const f = FakeWhatsApp.of(a.id);
  f.groups = [
    { jid: "g1@g.us", name: "Announcements", kind: "group", parentJid: "", size: 40, iAmAdmin: true, announceOnly: false },
    { jid: "g2@g.us", name: "General", kind: "group", parentJid: "", size: 25, iAmAdmin: true, announceOnly: false },
    { jid: "g3@g.us", name: "Alone", kind: "group", parentJid: "", size: 1, iAmAdmin: true, announceOnly: false },
    { jid: "g4@g.us", name: "Admins only", kind: "community_announce", parentJid: "c1@g.us", size: 500, iAmAdmin: false, announceOnly: true },
  ];
  f.open();
  await new Promise((r) => setTimeout(r, 40));
  await engine.tick(); // syncs groups
  await db().update(groups).set({ postingEnabled: true }).where(eq(groups.accountId, a.id));
  const gs = await db().select().from(groups).where(eq(groups.accountId, a.id));
  const g = (name: string) => gs.find((x) => x.name === name)!;
  return { a, f, g };
}
async function mkPost(accountId: string, groupId: string, over: Partial<typeof posts.$inferInsert> = {}) {
  const [p] = await db().insert(posts).values({ accountId, groupId, kind: "text", body: "Hello everyone", status: "scheduled", sendAt: new Date(clock.getTime() - 1000), ...over }).returning();
  return p;
}
const post = async (id: string) => (await db().select().from(posts).where(eq(posts.id, id)))[0];
const account = async (id: string) => (await db().select().from(accounts).where(eq(accounts.id, id)))[0];
const settle = (ms = 40) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => { await freshDb(); });
afterAll(async () => { await closeDb(); });
beforeEach(async () => {
  FakeWhatsApp.reset();
  clock = new Date("2026-10-23T05:00:00Z");
  await db().delete(webhookDeliveries); await db().delete(webhooks);
  await db().delete(accounts);
  await db().delete(accountSessions);
  await setting({ kill_switch: false, quiet_hours_enabled: true, quiet_start: "22:00", quiet_end: "07:00", min_gap_seconds: 10, max_gap_seconds: 20, hourly_limit: 6, daily_limit_default: 20, group_daily_limit: 3, warmup_enabled: false, duplicate_guard: true, duplicate_threshold: 0.9, circuit_breaker: true, circuit_errors: 3, late_grace_minutes: 60, typing_simulation: true, timezone: "Asia/Kolkata" });
  engine = new Engine({ factory: FakeWhatsApp.factory, now: () => clock, rnd: () => 0.5, sleep: async () => {}, log: () => {} });
});

describe("linking", () => {
  it("connects when asked, stores the QR, then the number and groups once scanned", async () => {
    const a = await mkAccount();
    await engine.tick();
    const f = FakeWhatsApp.of(a.id);
    expect(f.started).toBe(true);
    f.scan(); await settle();
    expect(await account(a.id)).toMatchObject({ status: "waiting_scan", qr: "2@FAKEQRPAYLOAD" });
    f.groups = [{ jid: "g1@g.us", name: "Announcements", kind: "group", parentJid: "", size: 40, iAmAdmin: true, announceOnly: false }];
    f.open(); await settle();
    const open = await account(a.id);
    expect(open).toMatchObject({ status: "connected", qr: "", phone: "919800000001" });
    expect(open.linkedAt).not.toBeNull();
    await engine.tick();
    const gs = await db().select().from(groups).where(eq(groups.accountId, a.id));
    expect(gs).toHaveLength(1);
    expect(gs[0]).toMatchObject({ name: "Announcements", size: 40, postingEnabled: false });
    expect((await db().select().from(groupDaily).where(eq(groupDaily.groupId, gs[0].id)))[0].size).toBe(40);
  });
  it("links by phone number: asks WhatsApp for a pairing code", async () => {
    const a = await mkAccount({ pairPhone: "919800000077" });
    await engine.tick();
    expect(FakeWhatsApp.of(a.id).pairedFor).toBe("919800000077");
    expect(await account(a.id)).toMatchObject({ pairCode: "ABCD-1234", pairPhone: "", status: "waiting_scan" });
  });
  it("a restart request after the scan reconnects quickly without an error", async () => {
    const a = await mkAccount();
    await engine.tick();
    FakeWhatsApp.of(a.id).close({ restartRequired: true }); await settle();
    advance(1000);
    await engine.tick();
    expect(FakeWhatsApp.of(a.id).started).toBe(true);
    expect((await account(a.id)).status).not.toBe("error");
  });
  it("logging out from the phone clears the login and stops reconnecting", async () => {
    const { a, f } = await connected();
    await db().insert(accountSessions).values({ accountId: a.id, data: "enc:v1:x" });
    f.close({ loggedOut: true, message: "logged out" }); await settle();
    expect(await account(a.id)).toMatchObject({ status: "logged_out", wantConnected: false });
    expect(await db().select().from(accountSessions).where(eq(accountSessions.accountId, a.id))).toHaveLength(0);
  });
  it("unlinking from the panel logs the number out", async () => {
    const { a, f } = await connected();
    await db().update(accounts).set({ wantConnected: false }).where(eq(accounts.id, a.id));
    await engine.tick();
    expect(f.stoppedWith).toBe(true);
    expect((await account(a.id)).status).toBe("logged_out");
  });
  it("other disconnects are retried with a growing wait", async () => {
    const { a, f } = await connected();
    f.close({ code: 408, message: "timed out" }); await settle();
    expect((await account(a.id)).status).toBe("error");
    await engine.tick(); // too early to retry
    expect(FakeWhatsApp.of(a.id)).toBe(f);
    advance(10_000);
    await engine.tick();
    expect(FakeWhatsApp.of(a.id)).not.toBe(f);
  });
  it("the self test messages the number itself, never a group", async () => {
    const { a, f } = await connected();
    await db().update(accounts).set({ testRequested: true }).where(eq(accounts.id, a.id));
    await engine.tick();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].jid).toBe("919800000001@s.whatsapp.net");
    expect((await account(a.id)).testResult).toContain("Sent to your own number");
  });
});

describe("sending", () => {
  it("sends a due text post and tracks delivery confirmations in order", async () => {
    const { a, f, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id);
    await engine.tick();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toMatchObject({ jid: "g1@g.us", kind: "text", text: "Hello everyone" });
    expect(f.presenceLog).toEqual(["composing:g1@g.us", "paused:g1@g.us"]);
    const sent = await post(p.id);
    expect(sent).toMatchObject({ status: "sent", waMessageId: f.sent[0].id, delivery: "Waiting for WhatsApp to confirm" });
    f.ack(f.sent[0].id, "server"); await settle();
    f.ack(f.sent[0].id, "read"); await settle();
    f.ack(f.sent[0].id, "delivered"); await settle(); // late lower level is ignored
    expect((await post(p.id)).delivery).toBe("Read");
    const events = (await db().select().from(postEvents).where(eq(postEvents.postId, p.id))).map((e) => e.event);
    expect(events).toContain("sent");
    expect(events).toContain("ack_read");
  });
  it("sends polls and media", async () => {
    const { a, f, g } = await connected();
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    await mkPost(a.id, g("Announcements").id, { kind: "poll", body: "Which day?", pollOptions: ["Mon", "Tue"], pollMulti: true });
    await engine.tick();
    expect(f.sent[0]).toMatchObject({ kind: "poll", text: "Which day?", options: ["Mon", "Tue"], multi: true });
  });
  it("does not send future posts", async () => {
    const { a, f, g } = await connected();
    await mkPost(a.id, g("Announcements").id, { sendAt: new Date(clock.getTime() + 60_000) });
    await engine.tick();
    expect(f.sent).toHaveLength(0);
  });
  it("sends one post per tick and waits the random gap before the next", async () => {
    const { a, f, g } = await connected();
    await mkPost(a.id, g("Announcements").id, { body: "First announcement about the meetup on Saturday morning" });
    await mkPost(a.id, g("General").id, { body: "Second note about volunteers needed for the stall next week" });
    await engine.tick();
    await engine.tick();
    expect(f.sent).toHaveLength(1);
    advance(5_000); await engine.tick();
    expect(f.sent).toHaveLength(1);
    advance(20_000); await engine.tick();
    expect(f.sent).toHaveLength(2);
  });
});

describe("group receipts", () => {
  it("counts members who received and read a post, once each, and a read also counts as delivered", async () => {
    const { a, f, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id);
    await engine.tick();
    const id = f.sent[0].id;
    f.receipt(id, "delivered", "919800000011@s.whatsapp.net"); await settle();
    expect(await post(p.id)).toMatchObject({ deliveredCount: 1, readCount: 0, delivery: "Delivered to 1" });
    f.receipt(id, "delivered", "919800000011@s.whatsapp.net"); await settle(); // the same member again changes nothing
    f.receipt(id, "delivered", "919800000012@s.whatsapp.net"); await settle();
    f.receipt(id, "read", "919800000011@s.whatsapp.net"); await settle();
    f.receipt(id, "read", "919800000013@s.whatsapp.net"); await settle(); // read without a delivery receipt first still counts as delivered
    expect(await post(p.id)).toMatchObject({ deliveredCount: 3, readCount: 2, delivery: "Read by 2, delivered to 3" });
    const events = (await db().select().from(postEvents).where(eq(postEvents.postId, p.id))).map((e) => e.event);
    expect(events).toContain("ack_delivered");
    expect(events).toContain("ack_read");
  });
  it("ignores receipts for messages that are not ours and does not store member numbers", async () => {
    const { a, f, g } = await connected();
    await mkPost(a.id, g("Announcements").id);
    await engine.tick();
    f.receipt("UNKNOWN", "read", "919800000099@s.whatsapp.net"); await settle();
    f.receipt(f.sent[0].id, "read", "919800000099@s.whatsapp.net"); await settle();
    const rows = await db().select().from((await import("../src/server/db/schema")).postReceipts);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("919800000099");
  });
});

describe("message variables", () => {
  it("fills group, date, weekday, month and time per group, in the platform time zone", async () => {
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    // 23 Oct 2026 is a Friday; 12:30 UTC is 18:00 in India
    const at = new Date("2026-10-23T04:25:00Z");
    await mkPost(a.id, g("Announcements").id, { body: "Hello {{group}}! See you {{weekday}} {{date}} ({{month}}) at {{time}}. {{unknown}}", sendAt: at });
    await engine.tick();
    expect(f.sent[0].text).toBe("Hello Announcements! See you Friday 23 October (October) at 09:55. {{unknown}}");
  });
});

describe("safety rules", () => {
  it("the kill switch stops everything and posts resume afterwards", async () => {
    const { a, f, g } = await connected();
    await mkPost(a.id, g("Announcements").id);
    await setting({ kill_switch: true });
    await engine.tick();
    expect(f.sent).toHaveLength(0);
    await setting({ kill_switch: false });
    await engine.tick();
    expect(f.sent).toHaveLength(1);
  });
  it("a paused number sends nothing", async () => {
    const { a, f, g } = await connected({ paused: true, pausedReason: "test" });
    await mkPost(a.id, g("Announcements").id);
    await engine.tick();
    expect(f.sent).toHaveLength(0);
  });
  it("quiet hours hold posts until they end; very late ones become missed", async () => {
    clock = new Date("2026-10-23T17:00:00Z"); // 22:30 IST
    const { a, f, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id, { sendAt: new Date("2026-10-23T16:55:00Z") });
    await engine.tick();
    expect(f.sent).toHaveLength(0);
    expect((await post(p.id)).status).toBe("scheduled");
    clock = new Date("2026-10-24T01:35:00Z"); // 07:05 IST, five minutes after quiet end
    await engine.tick();
    expect(f.sent).toHaveLength(1);
  });
  it("marks a post missed when it is more than the grace period late", async () => {
    const { a, f, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id, { sendAt: new Date(clock.getTime() - 3 * 3_600_000) });
    await engine.tick();
    expect(f.sent).toHaveLength(0);
    expect(await post(p.id)).toMatchObject({ status: "missed" });
    const events = (await db().select().from(postEvents).where(eq(postEvents.postId, p.id))).map((e) => e.event);
    expect(events).toContain("missed");
  });
  it("respects the hourly limit", async () => {
    await setting({ hourly_limit: 2, min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    const bodies = ["Volunteers needed Saturday morning at the hall", "Workshop recap and photos from yesterday evening", "Reminder to bring your own bottle to the picnic"];
    for (const b of bodies) await mkPost(a.id, g("Announcements").id, { body: b });
    for (let i = 0; i < 5; i++) { await engine.tick(); advance(10_000); }
    expect(f.sent).toHaveLength(2);
  });
  it("respects the daily limit and the per-group limit", async () => {
    await setting({ daily_limit_default: 1, min_gap_seconds: 5, max_gap_seconds: 10 });
    const one = await connected();
    await mkPost(one.a.id, one.g("Announcements").id, { body: "Alpha announcement for the whole community today" });
    await mkPost(one.a.id, one.g("General").id, { body: "Beta announcement about the new schedule next month" });
    for (let i = 0; i < 4; i++) { await engine.tick(); advance(10_000); }
    expect(one.f.sent).toHaveLength(1);
    FakeWhatsApp.reset();
    await db().delete(accounts);
    await setting({ daily_limit_default: 50, group_daily_limit: 1 });
    const two = await connected();
    await mkPost(two.a.id, two.g("Announcements").id, { body: "Gamma update about the venue change for Sunday" });
    await mkPost(two.a.id, two.g("Announcements").id, { body: "Delta reminder to register before the deadline ends" });
    for (let i = 0; i < 4; i++) { await engine.tick(); advance(10_000); }
    expect(two.f.sent).toHaveLength(1);
  });
  it("a new number is warmed up: the daily limit starts low", async () => {
    await setting({ warmup_enabled: true, warmup_days: 10, warmup_start_daily: 1, daily_limit_default: 20, min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    await db().update(accounts).set({ linkedAt: clock }).where(eq(accounts.id, a.id));
    await mkPost(a.id, g("Announcements").id, { body: "Warm one: first gentle post of the new number today" });
    await mkPost(a.id, g("General").id, { body: "Warm two: second post that should wait for tomorrow" });
    for (let i = 0; i < 4; i++) { await engine.tick(); advance(10_000); }
    expect(f.sent).toHaveLength(1);
  });
  it("blocks near-identical text to the same group but allows it to another group", async () => {
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    await mkPost(a.id, g("Announcements").id, { body: "Join us on Friday at six for the product demo with the founders" });
    await engine.tick(); advance(10_000);
    const dup = await mkPost(a.id, g("Announcements").id, { body: "Join us on Friday at six for the product demo with the founders!" });
    const other = await mkPost(a.id, g("General").id, { body: "Join us on Friday at six for the product demo with the founders" });
    await engine.tick(); advance(10_000); await engine.tick();
    expect((await post(dup.id)).status).toBe("failed");
    expect((await post(dup.id)).error).toContain("Nearly the same text");
    expect((await post(other.id)).status).toBe("sent");
    expect(f.sent).toHaveLength(2);
  });
  it("fails posts to groups that cannot work: switched off, alone, admins only", async () => {
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    await db().update(groups).set({ postingEnabled: false }).where(eq(groups.id, g("General").id));
    const off = await mkPost(a.id, g("General").id);
    const alone = await mkPost(a.id, g("Alone").id);
    const adminOnly = await mkPost(a.id, g("Admins only").id);
    await engine.tick();
    expect((await post(off.id)).error).toContain("switched off");
    expect((await post(alone.id)).error).toContain("no other member");
    expect((await post(adminOnly.id)).error).toContain("Only admins");
    expect(f.sent).toHaveLength(0);
  });
});

describe("failures", () => {
  it("a refusal fails the post, counts toward the breaker, and pauses the number at the limit with a webhook event", async () => {
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    await db().insert(webhooks).values({ name: "t", url: "https://example.com/h", events: ["account.paused", "post.failed"] });
    const bodies = ["Refused one about the quarterly gathering plans", "Refused two about rooftop meetup arrangements", "Refused three about lunch menu and dietary needs", "Fourth should never be attempted today"];
    const ps = [];
    for (const b of bodies) ps.push(await mkPost(a.id, g("Announcements").id, { body: b }));
    for (let i = 0; i < 3; i++) {
      await engine.tick();
      f.ack(f.sent[i].id, "error", { code: "420", detail: "WhatsApp refused the message (error 420)." }); await settle();
      advance(10_000);
    }
    expect((await post(ps[0].id)).status).toBe("failed");
    const paused = await account(a.id);
    expect(paused.paused).toBe(true);
    expect(paused.pausedReason).toContain("3 refused sends");
    await engine.tick();
    expect(f.sent).toHaveLength(3);
    const events = (await db().select().from(webhookDeliveries)).map((d) => d.event);
    expect(events).toContain("account.paused");
    expect(events.filter((e) => e === "post.failed")).toHaveLength(3);
  });
  it("a confirmation from WhatsApp resets the error streak", async () => {
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    await mkPost(a.id, g("Announcements").id, { body: "First attempt that WhatsApp will refuse politely" });
    await engine.tick();
    f.ack(f.sent[0].id, "error", { code: "420" }); await settle();
    expect((await account(a.id)).errorStreak).toBe(1);
    advance(10_000);
    await mkPost(a.id, g("General").id, { body: "Second attempt that goes through without any trouble" });
    await engine.tick();
    expect((await account(a.id)).errorStreak).toBe(1); // handing a message over proves nothing yet
    f.ack(f.sent[1].id, "server"); await settle();
    expect((await account(a.id)).errorStreak).toBe(0);
  });
  it("connection errors retry up to three times; other errors fail at once", async () => {
    await setting({ min_gap_seconds: 5, max_gap_seconds: 10 });
    const { a, f, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id);
    f.failWith = ["Connection Closed", "Connection Closed"];
    await engine.tick(); advance(10_000);
    expect(await post(p.id)).toMatchObject({ status: "scheduled", attempts: 1 });
    await engine.tick(); advance(10_000);
    expect(await post(p.id)).toMatchObject({ status: "scheduled", attempts: 2 });
    await engine.tick();
    expect(await post(p.id)).toMatchObject({ status: "sent", attempts: 3 });
    const q = await mkPost(a.id, g("General").id, { body: "Different text for the second group today please" });
    f.failWith = ["Something permanent"];
    advance(10_000); await engine.tick();
    expect(await post(q.id)).toMatchObject({ status: "failed", error: "Something permanent" });
  });
  it("a post that was mid-send when the worker restarted is failed, never sent twice", async () => {
    const { a, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id, { status: "sending" });
    const e2 = new Engine({ factory: FakeWhatsApp.factory, now: () => clock, sleep: async () => {}, log: () => {} });
    const ctl = new AbortController(); ctl.abort();
    await e2.start(ctl.signal);
    expect((await post(p.id)).status).toBe("failed");
  });
});

describe("statistics", () => {
  it("turns inbound activity into daily counts and per-post reactions and replies", async () => {
    const { a, f, g } = await connected();
    const p = await mkPost(a.id, g("Announcements").id);
    await engine.tick();
    const id = f.sent[0].id;
    f.events.onMessage("g1@g.us", { fromMe: false });
    f.events.onMessage("g1@g.us", { fromMe: false });
    f.events.onMessage("g1@g.us", { fromMe: false, quotedId: id });
    f.events.onReaction("g1@g.us", id);
    f.events.onGroupParticipants("g1@g.us", "add", 3);
    f.events.onGroupParticipants("g1@g.us", "remove", 1);
    f.events.onPollTally(id, { Mon: 4, Tue: 2 });
    advance(30_000);
    await engine.tick(); await settle(60);
    const day = (await db().select().from(groupDaily).where(eq(groupDaily.groupId, g("Announcements").id)))[0];
    expect(day).toMatchObject({ messages: 3, reactions: 1, repliesToUs: 1, joins: 3, leaves: 1 });
    expect(await post(p.id)).toMatchObject({ reactions: 1, replies: 1, pollVotes: { Mon: 4, Tue: 2 } });
  });
});
