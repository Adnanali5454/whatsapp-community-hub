/**
 * Community Hub database schema (PostgreSQL, Drizzle).
 *
 * Groups of tables:
 *   people      users, sessions, audit_log, api_keys
 *   platform    settings, settings_history, worker_heartbeat
 *   numbers     accounts (linked WhatsApp numbers), account_members, account_sessions (encrypted logins)
 *   audience    groups, group_daily (size and activity per day)
 *   content     media_blobs, templates, series, posts, post_events
 *   outbound    webhooks, webhook_deliveries
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, customType, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const ROLES = ["owner", "admin", "editor", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull(),
  name: text("name").notNull().default(""),
  passwordHash: text("password_hash").notNull(),
  role: text("role").$type<Role>().notNull().default("editor"),
  active: boolean("active").notNull().default(true),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("users_email_uq").on(sql`lower(${t.email})`)]);

export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ip: text("ip").notNull().default(""),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: createdAt(),
}, (t) => [index("sessions_user_idx").on(t.userId)]);

export const auditLog = pgTable("audit_log", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  userId: uuid("user_id"),
  userEmail: text("user_email").notNull().default(""),
  action: text("action").notNull(),
  target: text("target").notNull().default(""),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  ip: text("ip").notNull().default(""),
}, (t) => [index("audit_at_idx").on(t.at), index("audit_action_idx").on(t.action)]);

export const apiKeys = pgTable("api_keys", {
  id: id(),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull(),
  scopes: text("scopes").array().notNull().default(sql`ARRAY['posts:write','posts:read']::text[]`),
  /** numbers this key may use; empty means every number */
  accountIds: uuid("account_ids").array().notNull().default(sql`ARRAY[]::uuid[]`),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("api_keys_hash_uq").on(t.keyHash)]);

// ---- platform

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  /** plain text, or `enc:v1:...` when the setting is secret */
  value: text("value").notNull(),
  updatedBy: text("updated_by").notNull().default(""),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const settingsHistory = pgTable("settings_history", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  key: text("key").notNull(),
  oldValue: text("old_value").notNull().default(""),
  newValue: text("new_value").notNull().default(""),
  changedBy: text("changed_by").notNull().default(""),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("settings_history_key_idx").on(t.key, t.at)]);

export const workerHeartbeat = pgTable("worker_heartbeat", {
  id: text("id").primaryKey(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  info: jsonb("info").$type<Record<string, unknown>>().notNull().default({}),
});

// ---- numbers

export const ACCOUNT_STATUSES = ["not_linked", "waiting_scan", "connecting", "connected", "logged_out", "error", "paused"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const accounts = pgTable("accounts", {
  id: id(),
  label: text("label").notNull(),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  status: text("status").$type<AccountStatus>().notNull().default("not_linked"),
  wantConnected: boolean("want_connected").notNull().default(false),
  phone: text("phone").notNull().default(""),
  /** the current QR string while waiting for a scan (transient) */
  qr: text("qr").notNull().default(""),
  /** linking by phone number instead of a QR: set pairPhone, the worker writes pairCode */
  pairPhone: text("pair_phone").notNull().default(""),
  pairCode: text("pair_code").notNull().default(""),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  linkedAt: timestamp("linked_at", { withTimezone: true }),
  lastError: text("last_error").notNull().default(""),
  /** per-number overrides of the platform safety settings; null means "use the platform setting" */
  dailyLimit: integer("daily_limit"),
  paused: boolean("paused").notNull().default(false),
  /** consecutive refused sends; the circuit breaker pauses the number at the configured count */
  errorStreak: integer("error_streak").notNull().default(0),
  pausedReason: text("paused_reason").notNull().default(""),
  /** the self test: the worker sends a message to the number itself and records the result */
  testRequested: boolean("test_requested").notNull().default(false),
  testResult: text("test_result").notNull().default(""),
  /** the worker re-reads groups when this is null */
  groupsSyncedAt: timestamp("groups_synced_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const accountMembers = pgTable("account_members", {
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** manage: link, groups, settings of the number; post: create and schedule posts; view: analytics only */
  access: text("access").$type<"manage" | "post" | "view">().notNull().default("post"),
}, (t) => [primaryKey({ columns: [t.accountId, t.userId] })]);

export const accountSessions = pgTable("account_sessions", {
  accountId: uuid("account_id").primaryKey().references(() => accounts.id, { onDelete: "cascade" }),
  /** encrypted Baileys credentials and keys (enc:v1:...) */
  data: text("data").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---- audience

export const GROUP_KINDS = ["group", "community_announce", "community_parent", "channel"] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];

export const groups = pgTable("groups", {
  id: id(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  jid: text("jid").notNull(),
  name: text("name").notNull().default(""),
  kind: text("kind").$type<GroupKind>().notNull().default("group"),
  /** for a group inside a community: the community's id */
  parentJid: text("parent_jid").notNull().default(""),
  size: integer("size").notNull().default(0),
  iAmAdmin: boolean("i_am_admin").notNull().default(false),
  announceOnly: boolean("announce_only").notNull().default(false),
  postingEnabled: boolean("posting_enabled").notNull().default(false),
  tags: text("tags").array().notNull().default(sql`ARRAY[]::text[]`),
  syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("groups_account_jid_uq").on(t.accountId, t.jid), index("groups_account_idx").on(t.accountId)]);

/** One row per group per day: size at the end of the day, joins and leaves, and inbound activity counts (never message content). */
export const groupDaily = pgTable("group_daily", {
  groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  day: date("day").notNull(),
  size: integer("size").notNull().default(0),
  joins: integer("joins").notNull().default(0),
  leaves: integer("leaves").notNull().default(0),
  messages: integer("messages").notNull().default(0),
  reactions: integer("reactions").notNull().default(0),
  repliesToUs: integer("replies_to_us").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.groupId, t.day] })]);

// ---- content

export const mediaBlobs = pgTable("media_blobs", {
  id: id(),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  filename: text("filename").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: createdAt(),
});

export const POST_KINDS = ["text", "image", "video", "document", "poll"] as const;
export type PostKind = (typeof POST_KINDS)[number];
export const POST_STATUSES = ["draft", "scheduled", "sending", "sent", "failed", "missed", "cancelled"] as const;
export type PostStatus = (typeof POST_STATUSES)[number];

export const templates = pgTable("templates", {
  id: id(),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  kind: text("kind").$type<PostKind>().notNull().default("text"),
  body: text("body").notNull().default(""),
  mediaId: uuid("media_id").references(() => mediaBlobs.id, { onDelete: "set null" }),
  pollOptions: text("poll_options").array().notNull().default(sql`ARRAY[]::text[]`),
  shared: boolean("shared").notNull().default(false),
  createdAt: createdAt(),
});

export const series = pgTable("series", {
  id: id(),
  label: text("label").notNull().default(""),
  /** plan | import | recurring | ai | api */
  source: text("source").notNull().default("plan"),
  rule: jsonb("rule").$type<Record<string, unknown>>().notNull().default({}),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

export const posts = pgTable("posts", {
  id: id(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  seriesId: uuid("series_id").references(() => series.id, { onDelete: "set null" }),
  kind: text("kind").$type<PostKind>().notNull().default("text"),
  body: text("body").notNull().default(""),
  mediaId: uuid("media_id").references(() => mediaBlobs.id, { onDelete: "set null" }),
  pollOptions: text("poll_options").array().notNull().default(sql`ARRAY[]::text[]`),
  pollMulti: boolean("poll_multi").notNull().default(false),
  linkPreview: boolean("link_preview").notNull().default(true),
  sendAt: timestamp("send_at", { withTimezone: true }),
  status: text("status").$type<PostStatus>().notNull().default("draft"),
  error: text("error").notNull().default(""),
  attempts: integer("attempts").notNull().default(0),
  aiDrafted: boolean("ai_drafted").notNull().default(false),
  waMessageId: text("wa_message_id").notNull().default(""),
  delivery: text("delivery").notNull().default(""),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  /** members the post was delivered to and members who read it (from WhatsApp receipts; counts only) */
  deliveredCount: integer("delivered_count").notNull().default(0),
  readCount: integer("read_count").notNull().default(0),
  /** counts collected after sending (reactions, replies, poll votes) */
  reactions: integer("reactions").notNull().default(0),
  replies: integer("replies").notNull().default(0),
  pollVotes: jsonb("poll_votes").$type<Record<string, number>>().notNull().default({}),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
}, (t) => [
  index("posts_due_idx").on(t.status, t.sendAt),
  index("posts_account_idx").on(t.accountId, t.sendAt),
  index("posts_group_idx").on(t.groupId, t.sendAt),
  index("posts_series_idx").on(t.seriesId),
  index("posts_wa_idx").on(t.waMessageId),
]);

export const postEvents = pgTable("post_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  postId: uuid("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  event: text("event").notNull(),
  detail: text("detail").notNull().default(""),
}, (t) => [index("post_events_post_idx").on(t.postId, t.at)]);

/** One row per member per kind of receipt. The member is stored only as a one-way hash, so counts can be exact without keeping anyone's number. */
export const postReceipts = pgTable("post_receipts", {
  postId: uuid("post_id").notNull().references(() => posts.id, { onDelete: "cascade" }),
  memberHash: text("member_hash").notNull(),
  kind: text("kind").$type<"delivered" | "read">().notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.postId, t.memberHash, t.kind] })]);

// ---- outbound

export const webhooks = pgTable("webhooks", {
  id: id(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  /** encrypted signing secret (enc:v1:...) */
  secret: text("secret").notNull().default(""),
  events: text("events").array().notNull().default(sql`ARRAY['*']::text[]`),
  active: boolean("active").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  lastStatus: text("last_status").notNull().default(""),
  createdAt: createdAt(),
});

export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  webhookId: uuid("webhook_id").notNull().references(() => webhooks.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  status: text("status").$type<"pending" | "delivered" | "failed">().notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lastCode: integer("last_code"),
  lastError: text("last_error").notNull().default(""),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt)]);
