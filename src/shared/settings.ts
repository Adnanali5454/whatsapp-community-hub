/**
 * Every setting of Community Hub. This registry is the single source for the admin panel (it builds the form from it), for validation on the
 * server and for the defaults the app and the worker fall back to. Only DATABASE_URL and MASTER_KEY live outside it (see src/server/env.ts).
 */
export type SettingType = "string" | "text" | "number" | "boolean" | "select" | "secret" | "time" | "list";

export interface SettingDef {
  key: string;
  group: string;
  label: string;
  description: string;
  type: SettingType;
  default: string | number | boolean;
  options?: string[];
  min?: number;
  max?: number;
  unit?: string;
  /** shown masked, stored encrypted, never returned to the browser */
  secret?: boolean;
  /** which process reads it (informational; both read live from the database) */
  scope: "app" | "worker" | "both";
  /** true when a change only takes effect after the process restarts */
  restart?: boolean;
}

export const SETTING_GROUPS = ["General", "Security", "Safety", "AI", "Media", "Email", "Webhooks and API", "Retention", "Worker"] as const;

const s = (d: SettingDef): SettingDef => d;

export const SETTINGS: SettingDef[] = [
  // ---- General
  s({ key: "app_name", group: "General", label: "Product name", description: "Shown in the header, emails and the sign-in page.", type: "string", default: "Community Hub", scope: "app" }),
  s({ key: "base_url", group: "General", label: "Public address", description: "The address people open this in, for example https://hub.example.com. Used in emails and links.", type: "string", default: "", scope: "app" }),
  s({ key: "timezone", group: "General", label: "Time zone", description: "IANA name, for example Asia/Kolkata. Used for quiet hours, recurring posts, daily statistics and how times are shown.", type: "string", default: "Asia/Kolkata", scope: "both" }),

  // ---- Security
  s({ key: "session_ttl_hours", group: "Security", label: "Sign-in lasts", description: "How long a sign-in stays valid.", type: "number", default: 168, min: 1, max: 2160, unit: "hours", scope: "app" }),
  s({ key: "password_min_length", group: "Security", label: "Minimum password length", description: "Applies to new and changed passwords.", type: "number", default: 10, min: 8, max: 64, scope: "app" }),
  s({ key: "login_max_attempts", group: "Security", label: "Failed sign-ins before a lock", description: "After this many wrong passwords in a row the account is locked for a while.", type: "number", default: 5, min: 3, max: 20, scope: "app" }),
  s({ key: "login_lockout_minutes", group: "Security", label: "Lock duration", description: "How long a locked account waits.", type: "number", default: 15, min: 1, max: 1440, unit: "minutes", scope: "app" }),

  // ---- Safety (protects the numbers from WhatsApp restrictions)
  s({ key: "kill_switch", group: "Safety", label: "Stop all sending", description: "Emergency switch. While on, nothing is sent from any number. Scheduled posts wait and are marked Missed if they become too late.", type: "boolean", default: false, scope: "worker" }),
  s({ key: "daily_limit_default", group: "Safety", label: "Posts per number per day", description: "Most posts one number sends in any rolling 24 hours. A number can have its own lower or higher limit.", type: "number", default: 20, min: 1, max: 500, scope: "worker" }),
  s({ key: "hourly_limit", group: "Safety", label: "Posts per number per hour", description: "Most posts one number sends in any rolling hour.", type: "number", default: 6, min: 1, max: 100, scope: "worker" }),
  s({ key: "group_daily_limit", group: "Safety", label: "Posts per group per day", description: "Most posts to one group in any rolling 24 hours. More feels like spam to members.", type: "number", default: 3, min: 1, max: 50, scope: "worker" }),
  s({ key: "min_gap_seconds", group: "Safety", label: "Shortest wait between sends", description: "Each send waits a random time between the shortest and the longest value, so the pattern looks human.", type: "number", default: 45, min: 5, max: 3600, unit: "seconds", scope: "worker" }),
  s({ key: "max_gap_seconds", group: "Safety", label: "Longest wait between sends", description: "See the shortest wait.", type: "number", default: 120, min: 10, max: 7200, unit: "seconds", scope: "worker" }),
  s({ key: "typing_simulation", group: "Safety", label: "Show \"typing...\" before sending", description: "The number shows as typing for a few seconds before each message, like a person would.", type: "boolean", default: true, scope: "worker" }),
  s({ key: "warmup_enabled", group: "Safety", label: "Warm up new numbers", description: "A newly linked number starts with a low daily limit that grows each day until it reaches the normal limit.", type: "boolean", default: true, scope: "worker" }),
  s({ key: "warmup_days", group: "Safety", label: "Warm-up length", description: "Days from linking until the number may use its full daily limit.", type: "number", default: 14, min: 1, max: 60, unit: "days", scope: "worker" }),
  s({ key: "warmup_start_daily", group: "Safety", label: "Daily limit on day one", description: "The limit on the day the number is linked.", type: "number", default: 3, min: 1, max: 100, scope: "worker" }),
  s({ key: "quiet_hours_enabled", group: "Safety", label: "Quiet hours", description: "No sending during the quiet window, in the platform time zone.", type: "boolean", default: true, scope: "worker" }),
  s({ key: "quiet_start", group: "Safety", label: "Quiet hours start", description: "For example 22:00.", type: "time", default: "22:00", scope: "worker" }),
  s({ key: "quiet_end", group: "Safety", label: "Quiet hours end", description: "For example 07:00.", type: "time", default: "07:00", scope: "worker" }),
  s({ key: "late_grace_minutes", group: "Safety", label: "Latest a post may go out", description: "A post that is later than this when the worker gets to it is marked Missed instead of going out at the wrong time.", type: "number", default: 60, min: 1, max: 1440, unit: "minutes", scope: "worker" }),
  s({ key: "duplicate_guard", group: "Safety", label: "Block near-identical posts", description: "Refuse a post that is nearly the same as one sent to the same group recently.", type: "boolean", default: true, scope: "both" }),
  s({ key: "duplicate_threshold", group: "Safety", label: "Duplicate similarity", description: "0.5 to 1. Higher means only almost identical text is blocked.", type: "number", default: 0.9, min: 0.5, max: 1, scope: "both" }),
  s({ key: "duplicate_window_hours", group: "Safety", label: "Duplicate window", description: "How far back the duplicate check looks.", type: "number", default: 24, min: 1, max: 720, unit: "hours", scope: "both" }),
  s({ key: "circuit_breaker", group: "Safety", label: "Pause a number after repeated errors", description: "If a number gets several refusals in a row it is paused and the owner is told, to protect it from a restriction.", type: "boolean", default: true, scope: "worker" }),
  s({ key: "circuit_errors", group: "Safety", label: "Errors in a row before pausing", description: "See above.", type: "number", default: 3, min: 2, max: 20, scope: "worker" }),

  // ---- AI
  s({ key: "ai_enabled", group: "AI", label: "AI drafting", description: "Lets people draft posts with an AI service. Only the description they type is sent, never member data.", type: "boolean", default: false, scope: "app" }),
  s({ key: "ai_base_url", group: "AI", label: "AI service address", description: "Any OpenAI compatible chat completions service.", type: "string", default: "https://api.openai.com/v1", scope: "app" }),
  s({ key: "ai_api_key", group: "AI", label: "AI key", description: "Stored encrypted. Leave blank to keep the saved key.", type: "secret", default: "", secret: true, scope: "app" }),
  s({ key: "ai_model", group: "AI", label: "AI model", description: "Model name at the service.", type: "string", default: "gpt-4.1-mini", scope: "app" }),
  s({ key: "ai_temperature", group: "AI", label: "Creativity", description: "0 is predictable, 1 is varied.", type: "number", default: 0.7, min: 0, max: 1.5, scope: "app" }),
  s({ key: "ai_daily_limit_per_user", group: "AI", label: "AI requests per person per day", description: "Protects the AI budget.", type: "number", default: 12, min: 1, max: 500, scope: "app" }),
  s({ key: "ai_max_drafts", group: "AI", label: "Most drafts in one request", description: "How many post texts one request may ask for.", type: "number", default: 120, min: 1, max: 400, scope: "app" }),
  s({ key: "ai_system_prompt", group: "AI", label: "House style for AI posts", description: "Added to every AI request. Describe tone and rules that always apply.", type: "text", default: "You write WhatsApp community posts. Reply with ONLY a JSON array of strings, one string per post. Each post is 15 to 70 words, written for WhatsApp (short paragraphs, at most two emojis, no hashtags, no markdown). Vary the opening words. Never invent facts, offers, prices, dates or links that the brief does not give. Never name members.", scope: "app" }),

  // ---- Media
  s({ key: "max_upload_mb", group: "Media", label: "Largest upload", description: "Images, videos and documents above this size are refused.", type: "number", default: 16, min: 1, max: 64, unit: "MB", scope: "app" }),
  s({ key: "allowed_mime", group: "Media", label: "Allowed file types", description: "Comma separated MIME types.", type: "list", default: "image/jpeg,image/png,image/webp,video/mp4,application/pdf", scope: "app" }),

  // ---- Email
  s({ key: "smtp_host", group: "Email", label: "Mail server", description: "SMTP host. Leave blank to turn email off.", type: "string", default: "", scope: "app" }),
  s({ key: "smtp_port", group: "Email", label: "Mail port", description: "Usually 587 (STARTTLS) or 465 (secure).", type: "number", default: 587, min: 1, max: 65535, scope: "app" }),
  s({ key: "smtp_secure", group: "Email", label: "Secure connection from the start", description: "Turn on for port 465.", type: "boolean", default: false, scope: "app" }),
  s({ key: "smtp_user", group: "Email", label: "Mail user", description: "", type: "string", default: "", scope: "app" }),
  s({ key: "smtp_password", group: "Email", label: "Mail password", description: "Stored encrypted. Leave blank to keep the saved password.", type: "secret", default: "", secret: true, scope: "app" }),
  s({ key: "smtp_from", group: "Email", label: "From address", description: "For example Community Hub <hub@example.com>.", type: "string", default: "", scope: "app" }),
  s({ key: "notify_failures", group: "Email", label: "Email when something needs attention", description: "A number was paused or disconnected, or posts failed.", type: "boolean", default: false, scope: "both" }),
  s({ key: "notify_to", group: "Email", label: "Send alerts to", description: "Comma separated email addresses.", type: "list", default: "", scope: "both" }),

  // ---- Webhooks and API
  s({ key: "public_api_enabled", group: "Webhooks and API", label: "Public API", description: "Lets other systems create posts with an API key.", type: "boolean", default: true, scope: "app" }),
  s({ key: "api_rate_limit_per_minute", group: "Webhooks and API", label: "API requests per minute per key", description: "Above this the API answers 429.", type: "number", default: 120, min: 10, max: 10000, scope: "app" }),
  s({ key: "webhook_timeout_seconds", group: "Webhooks and API", label: "Webhook timeout", description: "How long to wait for a receiver.", type: "number", default: 10, min: 2, max: 60, unit: "seconds", scope: "worker" }),
  s({ key: "webhook_allow_private", group: "Webhooks and API", label: "Allow webhooks to private addresses", description: "Off blocks webhooks to localhost and internal network addresses, which protects the server. Turn on only for receivers on your own network.", type: "boolean", default: false, scope: "worker" }),
  s({ key: "webhook_max_attempts", group: "Webhooks and API", label: "Webhook attempts", description: "Tries before a delivery is marked failed (the wait doubles each time).", type: "number", default: 6, min: 1, max: 20, scope: "worker" }),

  // ---- Retention
  s({ key: "retention_audit_days", group: "Retention", label: "Keep the activity log", description: "0 keeps it forever.", type: "number", default: 365, min: 0, max: 3650, unit: "days", scope: "worker" }),
  s({ key: "retention_events_days", group: "Retention", label: "Keep delivery history", description: "Per-post history of sending and delivery. 0 keeps it forever.", type: "number", default: 180, min: 0, max: 3650, unit: "days", scope: "worker" }),
  s({ key: "retention_webhook_days", group: "Retention", label: "Keep webhook deliveries", description: "0 keeps them forever.", type: "number", default: 30, min: 0, max: 3650, unit: "days", scope: "worker" }),
  s({ key: "retention_sent_posts_days", group: "Retention", label: "Keep sent posts", description: "0 keeps them forever. Statistics are kept even when posts are removed.", type: "number", default: 0, min: 0, max: 3650, unit: "days", scope: "worker" }),

  // ---- Worker
  s({ key: "worker_tick_seconds", group: "Worker", label: "How often the worker looks for due posts", description: "Seconds between checks.", type: "number", default: 5, min: 1, max: 60, scope: "worker", restart: true }),
  s({ key: "group_sync_minutes", group: "Worker", label: "Re-read groups every", description: "How often each connected number refreshes its group list and sizes.", type: "number", default: 30, min: 5, max: 1440, unit: "minutes", scope: "worker" }),
  s({ key: "collect_inbound", group: "Worker", label: "Collect activity statistics", description: "Counts messages, reactions, replies to our posts, joins and leaves per group. Message text is never stored.", type: "boolean", default: true, scope: "worker" }),
  s({ key: "wa_browser_name", group: "Worker", label: "Device name in WhatsApp", description: "Shown under Linked devices on the phone.", type: "string", default: "Community Hub", scope: "worker", restart: true }),
  s({ key: "wa_log_level", group: "Worker", label: "WhatsApp library log level", description: "silent, warn, info or debug. Debug is very verbose; use it only to diagnose a connection.", type: "select", options: ["silent", "warn", "info", "debug"], default: "silent", scope: "worker", restart: true }),
];

export const SETTING_MAP = new Map(SETTINGS.map((x) => [x.key, x]));
export const defaultOf = (key: string) => SETTING_MAP.get(key)?.default;
