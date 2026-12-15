import type { AckLevel, CloseInfo, GroupInfo, MediaToSend, TransportEvents, TransportFactory, WaTransport } from "../src/worker/transport";

export interface SentMessage { jid: string; kind: "text" | "media" | "poll"; text?: string; media?: MediaToSend; options?: string[]; multi?: boolean; id: string }

/** A stand-in for WhatsApp: records what was sent and lets a test play the phone and the server. */
export class FakeWhatsApp implements WaTransport {
  static all = new Map<string, FakeWhatsApp>();
  static reset() { FakeWhatsApp.all.clear(); }
  static factory: TransportFactory = async (account, events) => { const f = new FakeWhatsApp(account.id, events); FakeWhatsApp.all.set(account.id, f); return f; };
  static of(accountId: string) { const f = FakeWhatsApp.all.get(accountId); if (!f) throw new Error("no fake transport for " + accountId); return f; }

  sent: SentMessage[] = [];
  groups: GroupInfo[] = [];
  presenceLog: string[] = [];
  started = false;
  stoppedWith: boolean | null = null;
  /** make the next sends throw this message (consumed one per send) */
  failWith: string[] = [];
  private seq = 0;
  phone = "919800000001";

  constructor(public accountId: string, public events: TransportEvents) {}

  async start() { this.started = true; }
  async stop(logout: boolean) { this.stoppedWith = logout; }
  async listGroups() { return this.groups; }
  ownJid() { return `${this.phone}@s.whatsapp.net`; }
  async presence(jid: string, state: "composing" | "paused") { this.presenceLog.push(`${state}:${jid}`); }
  async requestPairingCode(phone: string) { this.pairedFor = phone; return "ABCD-1234"; }
  pairedFor = "";

  private next(): string { return `3EB0FAKE${String(++this.seq).padStart(6, "0")}`; }
  private check() { const f = this.failWith.shift(); if (f) throw new Error(f); }
  async sendText(jid: string, text: string) { this.check(); const id = this.next(); this.sent.push({ jid, kind: "text", text, id }); return { id }; }
  async sendMedia(jid: string, media: MediaToSend) { this.check(); const id = this.next(); this.sent.push({ jid, kind: "media", media, id }); return { id }; }
  async sendPoll(jid: string, question: string, options: string[], multi: boolean) { this.check(); const id = this.next(); this.sent.push({ jid, kind: "poll", text: question, options, multi, id }); return { id }; }

  // ---- the phone and the server
  scan() { this.events.onQr("2@FAKEQRPAYLOAD"); }
  open() { this.events.onOpen({ phone: this.phone }); }
  close(info: Partial<CloseInfo> = {}) { this.events.onClose({ loggedOut: false, restartRequired: false, message: "closed", ...info }); }
  receipt(id: string, kind: "delivered" | "read", member: string) { this.events.onReceipt(id, kind, member); }
  ack(id: string, level: AckLevel, info?: { code?: string; detail?: string }) { this.events.onAck(id, level, info); }
}

export const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
