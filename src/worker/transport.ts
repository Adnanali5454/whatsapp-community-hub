/**
 * The boundary between the engine and WhatsApp. The engine only knows this interface, so the real connection (Baileys) can be replaced,
 * and tests drive the whole engine with a fake that behaves like WhatsApp without a network.
 */
import type { GroupKind } from "../server/db/schema";

export interface GroupInfo {
  jid: string;
  name: string;
  kind: GroupKind;
  /** the community a group belongs to */
  parentJid: string;
  size: number;
  iAmAdmin: boolean;
  announceOnly: boolean;
}

export type AckLevel = "error" | "server" | "delivered" | "read" | "played";

export interface CloseInfo {
  loggedOut: boolean;
  /** WhatsApp asks for a fresh connection right after a scan; not an error */
  restartRequired: boolean;
  code?: number;
  message: string;
}

export interface TransportEvents {
  onQr(qr: string): void;
  onPairCode(code: string): void;
  onOpen(info: { phone: string }): void;
  onClose(info: CloseInfo): void;
  onAck(messageId: string, level: AckLevel, info?: { code?: string; detail?: string }): void;
  onGroupParticipants(jid: string, action: "add" | "remove", count: number): void;
  /** inbound activity: counts only, never content */
  onMessage(jid: string, info: { fromMe: boolean; quotedId?: string }): void;
  onReaction(jid: string, targetMessageId: string): void;
  /** a member of a group received or read one of our messages (groups report receipts per member) */
  onReceipt(messageId: string, kind: "delivered" | "read", memberJid: string): void;
  onPollTally(messageId: string, tally: Record<string, number>): void;
}

export interface MediaToSend { kind: "image" | "video" | "document"; data: Buffer; mime: string; filename: string; caption: string }

export interface WaTransport {
  /** open the connection; resolves once the socket exists (the result arrives through the events) */
  start(): Promise<void>;
  stop(logout: boolean): Promise<void>;
  listGroups(): Promise<GroupInfo[]>;
  sendText(jid: string, text: string, opts: { linkPreview: boolean }): Promise<{ id: string }>;
  sendMedia(jid: string, media: MediaToSend): Promise<{ id: string }>;
  sendPoll(jid: string, question: string, options: string[], multi: boolean): Promise<{ id: string }>;
  presence(jid: string, state: "composing" | "paused"): Promise<void>;
  requestPairingCode(phone: string): Promise<string>;
  ownJid(): string | null;
}

export type TransportFactory = (account: { id: string; label: string }, events: TransportEvents) => Promise<WaTransport>;
