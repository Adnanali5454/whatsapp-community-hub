export type Role = "owner" | "admin" | "editor" | "viewer";
export interface Me { id: string; email: string; name: string; role: Role; mustChangePassword: boolean }
export interface PublicConfig { appName: string; needsSetup: boolean; timezone: string }

export type PostKind = "text" | "image" | "video" | "document" | "poll";
export type PostStatus = "draft" | "scheduled" | "sending" | "sent" | "failed" | "missed" | "cancelled";

export interface Account {
  id: string; label: string; status: string; wantConnected: boolean; phone: string; ownerId: string | null; ownerName?: string; access: "manage" | "post" | "view";
  lastSeenAt: string | null; linkedAt: string | null; lastError: string; dailyLimit: number | null; paused: boolean; pausedReason: string; errorStreak: number; testResult: string;
  groupsSyncedAt: string | null; qr?: string; pairCode?: string; groups?: number; sentLast24h?: number;
}
export interface Group { id: string; accountId: string; jid: string; name: string; kind: string; parentJid: string; size: number; iAmAdmin: boolean; announceOnly: boolean; postingEnabled: boolean; tags: string[] }
export interface Post {
  id: string; accountId: string; groupId: string; groupName: string; seriesId: string | null; kind: PostKind; body: string; mediaId: string | null; pollOptions: string[]; pollMulti: boolean;
  sendAt: string | null; status: PostStatus; error: string; delivery: string; deliveredCount: number; readCount: number; sentAt: string | null; reactions: number; replies: number; pollVotes: Record<string, number>; aiDrafted: boolean;
}
export interface Template { id: string; title: string; kind: PostKind; body: string; mediaId: string | null; pollOptions: string[]; shared: boolean; mine: boolean }
export interface UserRow { id: string; email: string; name: string; role: Role; active: boolean; mustChangePassword: boolean; lastLoginAt: string | null; createdAt: string; locked: boolean }
export interface SettingView {
  key: string; group: string; label: string; description: string; type: string; default: string | number | boolean; options?: string[]; min?: number; max?: number; unit?: string;
  secret?: boolean; scope: string; restart?: boolean; value: string | number | boolean; hasValue: boolean; changed: boolean;
}
