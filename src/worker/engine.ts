/**
 * The engine: keeps one WhatsApp connection per linked number and sends the posts that are due, under the safety rules.
 *
 * It talks to the web app only through the database (accounts.want_connected, accounts.qr, posts.status ...) and to WhatsApp only through the
 * WaTransport interface. One engine instance must run per database.
 *
 * Per tick, for each number: connect or disconnect as asked, serve the pairing and self test requests, refresh groups now and then, and send at
 * most ONE due post, and only when every rule allows it: kill switch, paused number, quiet hours, gap since the last send, hourly, daily
 * (with warm-up) and per-group limits, duplicate guard. A refusal from WhatsApp counts toward the circuit breaker, which pauses the number.
 */
import { and, asc, count, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "../server/db";
import { createHash } from "node:crypto";
import { accounts, accountSessions, groupDaily, groups, mediaBlobs, postReceipts, posts, postEvents, workerHeartbeat } from "../server/db/schema";
import { emitEvent } from "../server/events";
import { alertAdmins } from "../server/mail";
import { getSettings } from "../server/settings";
import { renderBody } from "./render";
import { classifySendError, dailyLimitFor, inQuietHours, quietEndAfter, randomGapMs, similarity, typingMs, zonedParts } from "./safety";
import type { AckLevel, GroupInfo, TransportEvents, TransportFactory, WaTransport } from "./transport";

type Account = typeof accounts.$inferSelect;
type Post = typeof posts.$inferSelect;
type S = Record<string, string | number | boolean>;

interface Live {
  transport: WaTransport;
  connected: boolean;
  closing: boolean;
  /** earliest time the next post may go out (random gap after each send) */
  nextSendAt: number;
  lastGroupSync: number;
}

export interface EngineOptions {
  factory: TransportFactory;
  now?: () => Date;
  rnd?: () => number;
  /** tests: do not wait for typing and gaps in real time */
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string) => void;
}

const ACK_TEXT: Record<AckLevel, string> = { error: "WhatsApp reported an error", server: "Accepted by WhatsApp", delivered: "Delivered", read: "Read", played: "Played" };
const ACK_RANK: Record<AckLevel, number> = { error: -1, server: 1, delivered: 2, read: 3, played: 4 };

export class Engine {
  private live = new Map<string, Live>();
  private retryAt = new Map<string, number>();
  private backoff = new Map<string, number>();
  /** inbound activity not yet written: key `${accountId}|${jid}` */
  private counters = new Map<string, { messages: number; reactions: number; replies: number; joins: number; leaves: number }>();
  private postCounters = new Map<string, { reactions: number; replies: number }>();
  private lastFlush = 0;
  private lastMaintenance = 0;
  readonly opts: Required<EngineOptions>;

  constructor(opts: EngineOptions) {
    this.opts = { now: () => new Date(), rnd: Math.random, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), log: (m) => console.log(`[worker] ${new Date().toISOString()} ${m}`), ...opts };
  }

  private now = () => this.opts.now();
  private log = (m: string) => this.opts.log(m);

  // ---------------------------------------------------------------- tick

  /** One pass over every number. Errors of one number never stop the others. */
  async tick(): Promise<void> {
    const rows = await db().select().from(accounts);
    const seen = new Set<string>();
    for (const acc of rows) {
      seen.add(acc.id);
      try { await this.tickAccount(acc); } catch (e) { this.log(`${acc.label}: ${(e as Error).message}`); }
    }
    for (const id of [...this.live.keys()]) if (!seen.has(id)) await this.disconnect(id, true);
    await this.flushStats().catch((e) => this.log(`stats flush failed: ${e.message}`));
    await db().insert(workerHeartbeat).values({ id: "worker", at: new Date(), info: { connected: [...this.live.entries()].filter(([, l]) => l.connected).length, numbers: rows.length } })
      .onConflictDoUpdate({ target: workerHeartbeat.id, set: { at: new Date(), info: { connected: [...this.live.entries()].filter(([, l]) => l.connected).length, numbers: rows.length } } });
  }

  private async tickAccount(acc: Account) {
    const live = this.live.get(acc.id);
    if (acc.wantConnected) {
      if (!live) {
        if ((this.retryAt.get(acc.id) ?? 0) <= this.now().getTime()) await this.connect(acc);
        return;
      }
      if (!live.connected) return;
      const s = (await getSettings()) as S;
      await this.setAccount(acc.id, { lastSeenAt: this.now() });
      if (acc.testRequested) await this.selfTest(acc, live);
      const syncMs = Number(s.group_sync_minutes) * 60_000;
      if (!acc.groupsSyncedAt || this.now().getTime() - live.lastGroupSync > syncMs) await this.syncGroups(acc, live).catch((e) => this.log(`${acc.label}: group sync failed: ${e.message}`));
      await this.sendDue(acc, live, s);
    } else if (live || ["connected", "waiting_scan", "connecting"].includes(acc.status)) {
      await this.disconnect(acc.id, true);
      await this.setAccount(acc.id, { status: "logged_out", qr: "", pairCode: "", pairPhone: "" });
      this.log(`${acc.label}: logged out`);
    }
  }

  private async setAccount(id: string, v: Partial<typeof accounts.$inferInsert>) {
    await db().update(accounts).set(v).where(eq(accounts.id, id));
  }

  // ---------------------------------------------------------------- connecting

  private async connect(acc: Account) {
    const events = this.eventsFor(acc);
    const transport = await this.opts.factory({ id: acc.id, label: acc.label }, events);
    const entry: Live = { transport, connected: false, closing: false, nextSendAt: 0, lastGroupSync: 0 };
    this.live.set(acc.id, entry);
    await this.setAccount(acc.id, { status: "connecting", lastError: "" });
    try {
      await transport.start();
      if (acc.pairPhone) {
        const code = await transport.requestPairingCode(acc.pairPhone);
        await this.setAccount(acc.id, { pairCode: code, pairPhone: "", status: "waiting_scan" });
      }
    } catch (e) {
      this.live.delete(acc.id);
      throw e;
    }
  }

  async disconnect(id: string, logout: boolean) {
    const l = this.live.get(id);
    if (l) {
      l.closing = true;
      this.live.delete(id);
      await l.transport.stop(logout).catch(() => {});
    }
    if (logout) await db().delete(accountSessions).where(eq(accountSessions.accountId, id));
  }

  private eventsFor(acc: Account): TransportEvents {
    const id = acc.id;
    const guard = <A extends unknown[]>(fn: (...a: A) => Promise<void>) => (...a: A) => { void fn(...a).catch((e) => this.log(`${acc.label}: event failed: ${(e as Error).message}`)); };
    return {
      onQr: guard(async (qr) => { await this.setAccount(id, { qr, status: "waiting_scan" }); }),
      onPairCode: guard(async (code) => { await this.setAccount(id, { pairCode: code, status: "waiting_scan" }); }),
      onOpen: guard(async ({ phone }) => {
        const l = this.live.get(id);
        if (l) l.connected = true;
        this.backoff.delete(id);
        const [cur] = await db().select().from(accounts).where(eq(accounts.id, id)).limit(1);
        await this.setAccount(id, { status: "connected", qr: "", pairCode: "", pairPhone: "", phone, lastError: "", lastSeenAt: this.now(), linkedAt: cur?.linkedAt ?? this.now(), groupsSyncedAt: null });
        await emitEvent("account.connected", { account: id, label: acc.label, phone });
        this.log(`${acc.label}: connected`);
      }),
      onClose: guard(async (info) => {
        const l = this.live.get(id);
        if (l) l.connected = false;
        if (l?.closing) return;
        this.live.delete(id);
        if (info.restartRequired) { this.retryAt.set(id, this.now().getTime() + 500); return; }
        if (info.loggedOut) {
          await db().delete(accountSessions).where(eq(accountSessions.accountId, id));
          await this.setAccount(id, { status: "logged_out", wantConnected: false, qr: "", pairCode: "", lastError: "Logged out from the phone. Link the number again to continue." });
          await emitEvent("account.logged_out", { account: id, label: acc.label });
          await alertAdmins(`${acc.label} was logged out`, `The number "${acc.label}" was logged out from the phone. Link it again in the admin panel to continue posting.`);
          return;
        }
        const wait = Math.min((this.backoff.get(id) ?? 4000) * 2, 120_000);
        this.backoff.set(id, wait);
        this.retryAt.set(id, this.now().getTime() + wait);
        await this.setAccount(id, { status: "error", lastError: `Disconnected (${info.code ?? "unknown"}): ${info.message}. Retrying.` });
        await emitEvent("account.disconnected", { account: id, label: acc.label, code: info.code ?? null });
      }),
      onAck: guard((mid, level, info) => this.handleAck(id, mid, level, info)),
      onGroupParticipants: (jid, action, n) => { const c = this.counter(id, jid); if (action === "add") c.joins += n; else c.leaves += n; },
      onMessage: (jid, info) => {
        const c = this.counter(id, jid);
        c.messages++;
        if (info.quotedId) { c.replies++; const p = this.postCounter(info.quotedId); p.replies++; }
      },
      onReceipt: guard((mid, kind, member) => this.handleReceipt(id, mid, kind, member)),
      onReaction: (jid, target) => { this.counter(id, jid).reactions++; this.postCounter(target).reactions++; },
      onPollTally: guard(async (mid, tally) => { await db().update(posts).set({ pollVotes: tally }).where(eq(posts.waMessageId, mid)); }),
    };
  }

  private counter(accountId: string, jid: string) {
    const k = `${accountId}|${jid}`;
    let c = this.counters.get(k);
    if (!c) this.counters.set(k, (c = { messages: 0, reactions: 0, replies: 0, joins: 0, leaves: 0 }));
    return c;
  }
  private postCounter(waId: string) {
    let c = this.postCounters.get(waId);
    if (!c) this.postCounters.set(waId, (c = { reactions: 0, replies: 0 }));
    return c;
  }

  // ---------------------------------------------------------------- groups

  async syncGroups(acc: Account, live: Live) {
    const list: GroupInfo[] = await live.transport.listGroups();
    const tz = String((await getSettings()).timezone);
    const day = zonedParts(this.now(), tz).ymd;
    for (const g of list) {
      const [row] = await db().insert(groups).values({ accountId: acc.id, jid: g.jid, name: g.name, kind: g.kind, parentJid: g.parentJid, size: g.size, iAmAdmin: g.iAmAdmin, announceOnly: g.announceOnly, syncedAt: this.now() })
        .onConflictDoUpdate({ target: [groups.accountId, groups.jid], set: { name: g.name, kind: g.kind, parentJid: g.parentJid, size: g.size, iAmAdmin: g.iAmAdmin, announceOnly: g.announceOnly, syncedAt: this.now() } }).returning({ id: groups.id });
      await db().insert(groupDaily).values({ groupId: row.id, day, size: g.size }).onConflictDoUpdate({ target: [groupDaily.groupId, groupDaily.day], set: { size: g.size } });
    }
    live.lastGroupSync = this.now().getTime();
    await this.setAccount(acc.id, { groupsSyncedAt: this.now() });
    await emitEvent("group.synced", { account: acc.id, groups: list.length });
    this.log(`${acc.label}: ${list.length} groups synced`);
  }

  private async selfTest(acc: Account, live: Live) {
    await this.setAccount(acc.id, { testRequested: false });
    try {
      const jid = live.transport.ownJid();
      if (!jid) throw new Error("The number is not ready yet.");
      await live.transport.sendText(jid, "Test from Community Hub: posting from this number works. Nothing was sent to any group.", { linkPreview: false });
      await this.setAccount(acc.id, { testResult: `Sent to your own number at ${this.now().toISOString()}. Check the "message yourself" chat in WhatsApp.` });
    } catch (e) {
      await this.setAccount(acc.id, { testResult: `Failed: ${(e as Error).message.slice(0, 200)}` });
    }
  }

  // ---------------------------------------------------------------- sending

  private async countSent(filter: ReturnType<typeof eq>, since: Date) {
    const [{ n }] = await db().select({ n: count() }).from(posts).where(and(filter, eq(posts.status, "sent"), gte(posts.sentAt, since)));
    return n;
  }

  /** Mark scheduled posts that are too late as missed. */
  private async expireLate(acc: Account, s: S) {
    const grace = Number(s.late_grace_minutes) * 60_000;
    const now = this.now();
    const tz = String(s.timezone);
    const candidates = await db().select().from(posts).where(and(eq(posts.accountId, acc.id), eq(posts.status, "scheduled"), lte(posts.sendAt, new Date(now.getTime() - 60_000))));
    for (const p of candidates) {
      if (!p.sendAt) continue;
      let due = p.sendAt;
      if (s.quiet_hours_enabled && inQuietHours(due, String(s.quiet_start), String(s.quiet_end), tz)) due = quietEndAfter(due, String(s.quiet_start), String(s.quiet_end), tz);
      if (now.getTime() > due.getTime() + grace) {
        await db().update(posts).set({ status: "missed", error: "Not sent: it was too late when the worker could send it. Move it to a new time to send it." }).where(eq(posts.id, p.id));
        await this.event(p.id, "missed", "too late");
        await emitEvent("post.missed", { post: p.id, account: acc.id, group: p.groupId });
      }
    }
  }

  private async event(postId: string, event: string, detail = "") {
    await db().insert(postEvents).values({ postId, event, detail });
  }

  async sendDue(acc: Account, live: Live, s: S): Promise<"sent" | "idle" | "blocked"> {
    if (s.kill_switch) return "blocked";
    await this.expireLate(acc, s);
    if (acc.paused) return "blocked";
    const now = this.now();
    const tz = String(s.timezone);
    if (s.quiet_hours_enabled && inQuietHours(now, String(s.quiet_start), String(s.quiet_end), tz)) return "blocked";
    if (now.getTime() < live.nextSendAt) return "blocked";

    const due = await db().select().from(posts).where(and(eq(posts.accountId, acc.id), eq(posts.status, "scheduled"), lte(posts.sendAt, now))).orderBy(asc(posts.sendAt)).limit(10);
    if (!due.length) return "idle";

    // number limits
    const hourAgo = new Date(now.getTime() - 3_600_000), dayAgo = new Date(now.getTime() - 86_400_000);
    const dailyCap = dailyLimitFor({
      linkedAt: acc.linkedAt, now, warmupEnabled: !!s.warmup_enabled, warmupDays: Number(s.warmup_days), startDaily: Number(s.warmup_start_daily),
      normal: acc.dailyLimit ?? Number(s.daily_limit_default),
    });
    if ((await this.countSent(eq(posts.accountId, acc.id), hourAgo)) >= Number(s.hourly_limit)) return "blocked";
    if ((await this.countSent(eq(posts.accountId, acc.id), dayAgo)) >= dailyCap) return "blocked";
    // keep the gap across restarts: look at the last send
    const [last] = await db().select({ at: posts.sentAt }).from(posts).where(and(eq(posts.accountId, acc.id), eq(posts.status, "sent"))).orderBy(sql`${posts.sentAt} desc nulls last`).limit(1);
    if (last?.at && now.getTime() - last.at.getTime() < Number(s.min_gap_seconds) * 1000) return "blocked";

    for (const p of due) {
      const verdict = await this.vet(p, s, dayAgo);
      if (verdict === "skip") continue;
      if (verdict !== "ok") { await this.fail(acc, p, verdict, false); continue; }
      await this.send(acc, live, p, s);
      live.nextSendAt = this.now().getTime() + randomGapMs(Number(s.min_gap_seconds), Number(s.max_gap_seconds), this.opts.rnd);
      return "sent";
    }
    return "blocked";
  }

  /** Per-post checks. "ok", "skip" (wait, maybe a later tick), or an error message that fails the post. */
  private async vet(p: Post, s: S, dayAgo: Date): Promise<string> {
    const [g] = await db().select().from(groups).where(eq(groups.id, p.groupId)).limit(1);
    if (!g) return "The group no longer exists.";
    if (!g.postingEnabled) return "Posting is switched off for this group.";
    if (g.size <= 1 && g.kind === "group") return "This group has no other member, and WhatsApp refuses posts to it.";
    if (g.announceOnly && !g.iAmAdmin) return "Only admins can post in this group and this number is not an admin there.";
    if ((await this.countSent(eq(posts.groupId, g.id), dayAgo)) >= Number(s.group_daily_limit)) return "skip";
    if (s.duplicate_guard && p.body.trim()) {
      const since = new Date(this.now().getTime() - Number(s.duplicate_window_hours) * 3_600_000);
      const recent = await db().select({ body: posts.body }).from(posts).where(and(eq(posts.groupId, g.id), eq(posts.status, "sent"), gte(posts.sentAt, since)));
      const threshold = Number(s.duplicate_threshold);
      const mine = renderBody(p.body, { group: g.name, at: p.sendAt ?? this.now(), timeZone: String(s.timezone) });
      if (recent.some((r) => r.body.trim() && similarity(r.body, mine) >= threshold)) return "Nearly the same text was already sent to this group recently. Change the wording or move the post.";
    }
    return "ok";
  }

  private async send(acc: Account, live: Live, p: Post, s: S) {
    const [g] = await db().select().from(groups).where(eq(groups.id, p.groupId)).limit(1);
    await db().update(posts).set({ status: "sending", attempts: p.attempts + 1 }).where(eq(posts.id, p.id));
    const text = renderBody(p.body, { group: g.name, at: p.sendAt ?? this.now(), timeZone: String(s.timezone) });
    try {
      if (s.typing_simulation) {
        await live.transport.presence(g.jid, "composing").catch(() => {});
        await this.opts.sleep(typingMs(text.length, this.opts.rnd));
        await live.transport.presence(g.jid, "paused").catch(() => {});
      }
      let result: { id: string };
      if (p.kind === "poll") {
        if (p.pollOptions.length < 2) throw new Error("The poll needs at least two options.");
        result = await live.transport.sendPoll(g.jid, text.slice(0, 250), p.pollOptions, p.pollMulti);
      } else if (p.kind === "text") {
        if (!text.trim()) throw new Error("The message is empty.");
        result = await live.transport.sendText(g.jid, text, { linkPreview: p.linkPreview });
      } else {
        if (!p.mediaId) throw new Error("The file is missing.");
        const [m] = await db().select().from(mediaBlobs).where(eq(mediaBlobs.id, p.mediaId)).limit(1);
        if (!m) throw new Error("The file is missing.");
        result = await live.transport.sendMedia(g.jid, { kind: p.kind, data: m.data, mime: m.mime, filename: m.filename, caption: text });
      }
      await db().update(posts).set({ status: "sent", sentAt: this.now(), waMessageId: result.id, delivery: "Waiting for WhatsApp to confirm", error: "" }).where(eq(posts.id, p.id));
      await this.event(p.id, "sent", result.id);
      await emitEvent("post.sent", { post: p.id, account: acc.id, group: g.id, groupName: g.name, kind: p.kind, messageId: result.id });
    } catch (e) {
      const message = (e as Error).message || "Send failed";
      if (classifySendError(message) === "transient" && p.attempts + 1 < 3) {
        await db().update(posts).set({ status: "scheduled", error: `Will retry: ${message}` }).where(eq(posts.id, p.id));
        await this.event(p.id, "retry", message);
      } else {
        await this.fail(acc, { ...p, attempts: p.attempts + 1 }, message, true);
      }
    }
  }

  /** Mark a post failed. `refused` failures (WhatsApp said no) count toward the circuit breaker. */
  private async fail(acc: Account, p: Post, message: string, refused: boolean) {
    await db().update(posts).set({ status: "failed", error: message.slice(0, 400) }).where(eq(posts.id, p.id));
    await this.event(p.id, "failed", message);
    await emitEvent("post.failed", { post: p.id, account: acc.id, group: p.groupId, error: message });
    if (refused) await this.refusal(acc, message);
  }

  /** Count a refusal and pause the number when too many come in a row. */
  private async refusal(acc: Account, message: string) {
    const s = await getSettings();
    const [cur] = await db().update(accounts).set({ errorStreak: sql`${accounts.errorStreak} + 1` }).where(eq(accounts.id, acc.id)).returning({ streak: accounts.errorStreak, paused: accounts.paused });
    if (s.circuit_breaker && cur && !cur.paused && cur.streak >= Number(s.circuit_errors)) {
      const reason = `Paused automatically after ${cur.streak} refused sends in a row. Last: ${message.slice(0, 160)}`;
      await this.setAccount(acc.id, { paused: true, pausedReason: reason });
      await emitEvent("account.paused", { account: acc.id, label: acc.label, reason });
      await alertAdmins(`${acc.label} was paused`, `${reason}\n\nCheck the number on your phone, then resume it in the admin panel under Numbers.`);
      this.log(`${acc.label}: ${reason}`);
    }
  }

  // ---------------------------------------------------------------- acknowledgements

  private async handleAck(accountId: string, messageId: string, level: AckLevel, info?: { code?: string; detail?: string }) {
    const [p] = await db().select().from(posts).where(and(eq(posts.waMessageId, messageId), eq(posts.accountId, accountId))).limit(1);
    if (!p) return;
    if (level === "error") {
      const message = info?.detail || `WhatsApp refused the message (error ${info?.code ?? "unknown"}).`;
      await db().update(posts).set({ status: "failed", error: message, delivery: ACK_TEXT.error }).where(eq(posts.id, p.id));
      await this.event(p.id, "ack_error", message);
      await emitEvent("post.failed", { post: p.id, account: accountId, group: p.groupId, error: message });
      const [acc] = await db().select().from(accounts).where(eq(accounts.id, accountId)).limit(1);
      if (acc) await this.refusal(acc, message);
      return;
    }
    // WhatsApp accepting a message is the proof the number is healthy: only now does the refusal streak reset
    await this.setAccount(accountId, { errorStreak: 0 });
    const current = (Object.entries(ACK_TEXT).find(([, t]) => t === p.delivery)?.[0] ?? "") as AckLevel | "";
    if (current && ACK_RANK[current] >= ACK_RANK[level]) return;
    await db().update(posts).set({ delivery: ACK_TEXT[level] }).where(eq(posts.id, p.id));
    await this.event(p.id, `ack_${level}`);
    if (level === "delivered") await emitEvent("post.delivered", { post: p.id, account: accountId, group: p.groupId });
    if (level === "read") await emitEvent("post.read", { post: p.id, account: accountId, group: p.groupId });
  }

  /** A member received or read one of our group messages. Counted once per member and kind; a read also counts as delivered. */
  private async handleReceipt(accountId: string, messageId: string, kind: "delivered" | "read", memberJid: string) {
    const [p] = await db().select({ id: posts.id }).from(posts).where(and(eq(posts.waMessageId, messageId), eq(posts.accountId, accountId))).limit(1);
    if (!p) return;
    const memberHash = createHash("sha256").update(`receipt:${p.id}:${memberJid.split(":")[0].split("@")[0]}`).digest("hex").slice(0, 24);
    const ins = await db().insert(postReceipts).values({ postId: p.id, memberHash, kind }).onConflictDoNothing().returning({ k: postReceipts.kind });
    if (!ins.length) return;
    const [c] = await db().execute<{ delivered: number; read: number }>(sql`
      select count(distinct member_hash)::int as delivered, (count(distinct member_hash) filter (where kind = 'read'))::int as read from post_receipts where post_id = ${p.id}`) as unknown as Array<{ delivered: number; read: number }>;
    const text = c.read > 0 ? `Read by ${c.read}, delivered to ${c.delivered}` : `Delivered to ${c.delivered}`;
    await db().update(posts).set({ deliveredCount: c.delivered, readCount: c.read, delivery: text }).where(eq(posts.id, p.id));
    await this.setAccount(accountId, { errorStreak: 0 });
    if (ins[0].k === "read" && c.read === 1) { await this.event(p.id, "ack_read", "first reader"); await emitEvent("post.read", { post: p.id, account: accountId }); }
    if (c.delivered === 1 && kind === "delivered") { await this.event(p.id, "ack_delivered", "first delivery"); await emitEvent("post.delivered", { post: p.id, account: accountId }); }
  }

  /** Sent posts for which WhatsApp has reported nothing after two minutes. */
  async expireAcks() {
    const cutoff = new Date(this.now().getTime() - 120_000);
    await db().update(posts).set({ delivery: "Sent. No receipts yet: members may be offline or have read receipts switched off." })
      .where(and(eq(posts.status, "sent"), eq(posts.delivery, "Waiting for WhatsApp to confirm"), sql`${posts.sentAt} < ${cutoff}`));
  }

  // ---------------------------------------------------------------- statistics

  async flushStats() {
    if (this.now().getTime() - this.lastFlush < 20_000) return;
    this.lastFlush = this.now().getTime();
    const tz = String((await getSettings()).timezone);
    const day = zonedParts(this.now(), tz).ymd;
    const entries = [...this.counters.entries()];
    this.counters.clear();
    for (const [key, c] of entries) {
      const [accountId, jid] = key.split("|");
      const [g] = await db().select({ id: groups.id }).from(groups).where(and(eq(groups.accountId, accountId), eq(groups.jid, jid))).limit(1);
      if (!g) continue;
      await db().insert(groupDaily).values({ groupId: g.id, day, messages: c.messages, reactions: c.reactions, repliesToUs: c.replies, joins: c.joins, leaves: c.leaves })
        .onConflictDoUpdate({ target: [groupDaily.groupId, groupDaily.day], set: {
          messages: sql`${groupDaily.messages} + ${c.messages}`, reactions: sql`${groupDaily.reactions} + ${c.reactions}`, repliesToUs: sql`${groupDaily.repliesToUs} + ${c.replies}`,
          joins: sql`${groupDaily.joins} + ${c.joins}`, leaves: sql`${groupDaily.leaves} + ${c.leaves}`,
        } });
    }
    const posted = [...this.postCounters.entries()];
    this.postCounters.clear();
    for (const [waId, c] of posted) {
      await db().update(posts).set({ reactions: sql`${posts.reactions} + ${c.reactions}`, replies: sql`${posts.replies} + ${c.replies}` }).where(eq(posts.waMessageId, waId));
    }
  }

  // ---------------------------------------------------------------- lifecycle

  async start(signal?: AbortSignal) {
    this.log("started");
    // a post that was being sent when the worker stopped may or may not have gone out: never send it twice by mistake
    await db().update(posts).set({ status: "failed", error: "The worker restarted while sending. Check the group before sending it again." }).where(eq(posts.status, "sending"));
    while (!signal?.aborted) {
      const every = Number((await getSettings()).worker_tick_seconds) * 1000;
      await this.tick().catch((e) => this.log(`tick failed: ${(e as Error).message}`));
      await this.expireAcks().catch(() => {});
      await new Promise((r) => setTimeout(r, every));
    }
    for (const id of [...this.live.keys()]) await this.disconnect(id, false);
    this.log("stopped");
  }

  isConnected(accountId: string) { return !!this.live.get(accountId)?.connected; }
  liveIds() { return [...this.live.keys()]; }
}

