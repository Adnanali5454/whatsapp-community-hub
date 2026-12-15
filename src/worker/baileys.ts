/**
 * The real WhatsApp connection, through @whiskeysockets/baileys (the WhatsApp Web protocol; unofficial, see docs/RISKS.md).
 *
 * One BaileysTransport per linked number. The login (credentials and keys) is kept in the database, encrypted with MASTER_KEY, and saved
 * immediately for credentials and shortly after for key changes. Everything WhatsApp tells us is turned into the small TransportEvents set
 * the engine understands; message text is never read beyond what is needed to count replies.
 */
import makeWASocket, {
  BufferJSON, DisconnectReason, fetchLatestBaileysVersion, getAggregateVotesInPollMessage, initAuthCreds, makeCacheableSignalKeyStore, proto, type AuthenticationCreds, type WASocket,
} from "@whiskeysockets/baileys";
import { eq } from "drizzle-orm";
import pino from "pino";
import { decrypt, encrypt } from "../server/crypto";
import { db } from "../server/db";
import { accountSessions } from "../server/db/schema";
import { getSetting } from "../server/settings";
import type { AckLevel, GroupInfo, MediaToSend, TransportEvents, TransportFactory, WaTransport } from "./transport";

type Dict = Record<string, any>;
const strip = (jid: unknown) => String(jid ?? "").split(":")[0].split("@")[0];

/** Baileys authentication state stored in the database: one encrypted JSON document per number. */
async function dbAuthState(accountId: string, logger: pino.Logger) {
  const [row] = await db().select().from(accountSessions).where(eq(accountSessions.accountId, accountId)).limit(1);
  let creds: AuthenticationCreds = initAuthCreds();
  let keys: Dict = {};
  if (row?.data) {
    try {
      const parsed = JSON.parse(decrypt(row.data), BufferJSON.reviver);
      creds = parsed.creds ?? creds;
      keys = parsed.keys ?? {};
    } catch { /* a damaged login is replaced by a new link */ }
  }
  let timer: NodeJS.Timeout | null = null;
  const save = async () => {
    const data = encrypt(JSON.stringify({ creds, keys }, BufferJSON.replacer));
    await db().insert(accountSessions).values({ accountId, data }).onConflictDoUpdate({ target: accountSessions.accountId, set: { data, updatedAt: new Date() } });
  };
  const later = () => {
    if (timer) return;
    timer = setTimeout(() => { timer = null; void save().catch((e) => console.error("[wa] saving the login failed:", e.message)); }, 2000);
  };
  const store = {
    get: async (type: string, ids: string[]) => {
      const out: Dict = {};
      for (const id of ids) {
        let v = keys[type]?.[id];
        if (type === "app-state-sync-key" && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
        if (v !== undefined) out[id] = v;
      }
      return out;
    },
    set: async (data: Dict) => {
      for (const type of Object.keys(data)) {
        keys[type] ??= {};
        for (const id of Object.keys(data[type])) {
          if (data[type][id] == null) delete keys[type][id];
          else keys[type][id] = data[type][id];
        }
      }
      later();
    },
  };
  return {
    state: { creds, keys: makeCacheableSignalKeyStore(store as never, logger) },
    saveCreds: () => save(),
    flush: async () => { if (timer) { clearTimeout(timer); timer = null; } await save(); },
  };
}

let versionCache: { at: number; version: [number, number, number] } | null = null;
async function waVersion() {
  if (versionCache && Date.now() - versionCache.at < 6 * 3_600_000) return versionCache.version;
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined as unknown as [number, number, number] }));
  if (version) versionCache = { at: Date.now(), version };
  return version;
}

class BaileysTransport implements WaTransport {
  private sock: WASocket | null = null;
  private auth!: Awaited<ReturnType<typeof dbAuthState>>;
  private sent = new Map<string, proto.IMessage>();
  private closing = false;

  constructor(private accountId: string, private events: TransportEvents) {}

  async start() {
    const level = await getSetting<string>("wa_log_level");
    const logger = pino({ level });
    this.auth = await dbAuthState(this.accountId, logger);
    const browser = await getSetting<string>("wa_browser_name");
    const sock = makeWASocket({
      auth: this.auth.state, logger, version: await waVersion(), browser: [browser, "Chrome", "1.0"], syncFullHistory: false, markOnlineOnConnect: false,
      getMessage: async (key) => this.sent.get(String(key.id)),
    });
    this.sock = sock;

    sock.ev.on("creds.update", () => { void this.auth.saveCreds().catch((e) => console.error("[wa] saving the login failed:", e.message)); });
    sock.ev.on("connection.update", (u) => {
      if (u.qr) this.events.onQr(u.qr);
      if (u.connection === "open") {
        void this.auth.flush().catch(() => {});
        this.events.onOpen({ phone: strip(sock.user?.id) });
      }
      if (u.connection === "close") {
        void this.auth.flush().catch(() => {});
        if (this.closing) return;
        const err = u.lastDisconnect?.error as { output?: { statusCode?: number }; message?: string } | undefined;
        const code = err?.output?.statusCode;
        this.events.onClose({ loggedOut: code === DisconnectReason.loggedOut, restartRequired: code === DisconnectReason.restartRequired, code, message: err?.message ?? "connection closed" });
      }
    });

    sock.ev.on("messages.update", (updates) => {
      for (const u of updates) {
        const id = String(u.key?.id ?? "");
        const status = (u.update as Dict)?.status;
        if (id && typeof status === "number") {
          const level: AckLevel | null = status === 0 ? "error" : status === 2 ? "server" : status === 3 ? "delivered" : status === 4 ? "read" : status >= 5 ? "played" : null;
          if (level === "error") void this.explain(u.key.remoteJid ?? "", String((u.update as Dict)?.messageStubParameters?.[0] ?? "")).then((detail) => this.events.onAck(id, "error", { code: String((u.update as Dict)?.messageStubParameters?.[0] ?? ""), detail }));
          else if (level) this.events.onAck(id, level);
        }
        const pollUpdates = (u.update as Dict)?.pollUpdates;
        const original = this.sent.get(id);
        if (pollUpdates && original) {
          try {
            const votes = getAggregateVotesInPollMessage({ message: original, pollUpdates }, strip(sock.user?.id) + "@s.whatsapp.net");
            this.events.onPollTally(id, Object.fromEntries(votes.map((v) => [v.name, v.voters.length])));
          } catch { /* a tally that cannot be decrypted is skipped */ }
        }
      }
    });

    sock.ev.on("messages.upsert", ({ messages }) => {
      for (const m of messages) {
        const jid = m.key.remoteJid ?? "";
        if (!jid.endsWith("@g.us")) continue;
        const ctx = (m.message?.extendedTextMessage ?? m.message?.imageMessage ?? m.message?.videoMessage ?? m.message?.documentMessage)?.contextInfo;
        this.events.onMessage(jid, { fromMe: !!m.key.fromMe, quotedId: ctx?.stanzaId ?? undefined });
      }
    });
    // in groups WhatsApp reports delivery and read receipts one member at a time, through this event (messages.update only covers one to one chats)
    sock.ev.on("message-receipt.update", (updates) => {
      for (const u of updates) {
        const id = String(u.key?.id ?? "");
        const r = u.receipt as Dict;
        if (!id || !r?.userJid) continue;
        if (r.readTimestamp || r.playedTimestamp) this.events.onReceipt(id, "read", String(r.userJid));
        else if (r.receiptTimestamp) this.events.onReceipt(id, "delivered", String(r.userJid));
      }
    });
    sock.ev.on("messages.reaction", (rs) => {
      for (const r of rs) if (r.key.remoteJid?.endsWith("@g.us") && r.reaction?.text) this.events.onReaction(r.key.remoteJid, String(r.key.id));
    });
    sock.ev.on("group-participants.update", (e) => {
      if (e.action === "add" || e.action === "remove") this.events.onGroupParticipants(e.id, e.action, e.participants.length);
    });
  }

  async stop(logout: boolean) {
    this.closing = true;
    const s = this.sock;
    this.sock = null;
    if (!s) return;
    if (logout) await s.logout().catch(() => {});
    else { await this.auth?.flush().catch(() => {}); s.end(undefined); }
  }

  private need(): WASocket {
    if (!this.sock) throw new Error("Not connected");
    return this.sock;
  }

  ownJid() { return this.sock?.user?.id ? `${strip(this.sock.user.id)}@s.whatsapp.net` : null; }

  async requestPairingCode(phone: string) {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 8) throw new Error("Enter the number with its country code, for example 919812345678.");
    const code = await this.need().requestPairingCode(digits);
    this.events.onPairCode(code);
    return code;
  }

  async listGroups(): Promise<GroupInfo[]> {
    const sock = this.need();
    const all = await sock.groupFetchAllParticipating();
    const mine = new Set([strip(sock.user?.id), strip((sock.user as Dict | undefined)?.lid)].filter(Boolean));
    return Object.values(all).map((g): GroupInfo => {
      const me = (g.participants ?? []).find((p: Dict) => [p.id, p.lid, p.phoneNumber].some((v) => mine.has(strip(v))));
      return {
        jid: g.id, name: String(g.subject ?? ""), kind: g.isCommunity ? "community_parent" : g.isCommunityAnnounce ? "community_announce" : "group",
        parentJid: String(g.linkedParent ?? ""), size: g.size ?? (g.participants ?? []).length, iAmAdmin: !!me?.admin, announceOnly: !!g.announce,
      };
    });
  }

  private remember(msg: proto.IWebMessageInfo | undefined): string {
    const id = String(msg?.key?.id ?? "");
    if (id && msg?.message) {
      this.sent.set(id, msg.message);
      if (this.sent.size > 500) this.sent.delete(this.sent.keys().next().value as string);
    }
    return id;
  }

  async sendText(jid: string, text: string) { return { id: this.remember(await this.need().sendMessage(jid, { text })) }; }

  async sendMedia(jid: string, m: MediaToSend) {
    const sock = this.need();
    const caption = m.caption || undefined;
    const content = m.kind === "image" ? { image: m.data, caption, mimetype: m.mime }
      : m.kind === "video" ? { video: m.data, caption, mimetype: m.mime }
      : { document: m.data, caption, mimetype: m.mime, fileName: m.filename };
    return { id: this.remember(await sock.sendMessage(jid, content)) };
  }

  async sendPoll(jid: string, question: string, options: string[], multi: boolean) {
    return { id: this.remember(await this.need().sendMessage(jid, { poll: { name: question, values: options, selectableCount: multi ? options.length : 1 } })) };
  }

  async presence(jid: string, state: "composing" | "paused") { await this.need().sendPresenceUpdate(state, jid); }

  /** WhatsApp only says "error 420"; look at the group to say why in words. */
  private async explain(jid: string, code: string): Promise<string> {
    const sock = this.sock;
    if (!sock || !jid.endsWith("@g.us")) return `WhatsApp refused the message (error ${code || "unknown"}).`;
    try {
      const md = await sock.groupMetadata(jid);
      const mine = new Set([strip(sock.user?.id), strip((sock.user as Dict | undefined)?.lid)].filter(Boolean));
      const me = (md.participants ?? []).find((p: Dict) => [p.id, p.lid, p.phoneNumber].some((v) => mine.has(strip(v))));
      if (!me) return `WhatsApp refused (error ${code}): this number is not a member of "${md.subject}" any more.`;
      if (md.announce && !me.admin) return `WhatsApp refused (error ${code}): only admins can send in "${md.subject}" and this number is not an admin there.`;
      if ((md.participants ?? []).length <= 1) return `WhatsApp refused (error ${code}): "${md.subject}" has no other member.`;
      return `WhatsApp refused the message (error ${code}) although this number is ${me.admin ? "an admin" : "a member"} of "${md.subject}". The number may be restricted from sending; try the self test and another group.`;
    } catch (e) {
      return `WhatsApp refused the message (error ${code}). The group could not be checked: ${(e as Error).message.slice(0, 80)}`;
    }
  }
}

export const baileysFactory: TransportFactory = async (account, events) => new BaileysTransport(account.id, events);

/** The signal library prints whole session objects (key material) with console.info and console.warn; keep that out of the logs. */
export function quietSignalLogs() {
  console.info = () => {};
  const warn = console.warn.bind(console);
  console.warn = (...a: unknown[]) => { if (typeof a[0] === "string" && /session|prekey|identity/i.test(a[0])) return; warn(...a.map((x) => (typeof x === "object" ? "[object]" : x))); };
}
