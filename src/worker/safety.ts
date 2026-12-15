/**
 * Pure helpers behind the safety engine (no database): quiet hours, warm-up limits, human-like waits and duplicate detection.
 * The worker feeds them the current settings; keeping them pure makes every rule easy to test.
 */

export function zonedParts(date: Date, timeZone: string): { ymd: string; hour: number; minute: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

const minutesOf = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

/** True when `date` falls inside the quiet window (which may wrap midnight, for example 22:00 to 07:00). */
export function inQuietHours(date: Date, start: string, end: string, timeZone: string): boolean {
  const { hour, minute } = zonedParts(date, timeZone);
  const t = hour * 60 + minute, a = minutesOf(start), b = minutesOf(end);
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}

/** The first moment at or after `date` that is outside quiet hours (minute resolution). */
export function quietEndAfter(date: Date, start: string, end: string, timeZone: string): Date {
  let d = new Date(Math.floor(date.getTime() / 60000) * 60000);
  for (let i = 0; i < 24 * 60 + 1 && inQuietHours(d, start, end, timeZone); i++) d = new Date(d.getTime() + 60000);
  return d;
}

/** Daily limit for a number: the normal limit, or a ramp from the start limit during the warm-up days after linking. */
export function dailyLimitFor(opts: { linkedAt: Date | null; now: Date; warmupEnabled: boolean; warmupDays: number; startDaily: number; normal: number }): number {
  const { linkedAt, now, warmupEnabled, warmupDays, startDaily, normal } = opts;
  if (!warmupEnabled || !linkedAt || warmupDays <= 0) return normal;
  const days = (now.getTime() - linkedAt.getTime()) / 86_400_000;
  if (days >= warmupDays) return normal;
  const start = Math.min(startDaily, normal);
  return Math.max(start, Math.min(normal, Math.floor(start + ((normal - start) * Math.max(days, 0)) / warmupDays)));
}

/** A random wait in milliseconds between the shortest and longest gap, skewed toward the middle like a person. */
export function randomGapMs(minSeconds: number, maxSeconds: number, rnd: () => number = Math.random): number {
  const lo = Math.min(minSeconds, maxSeconds), hi = Math.max(minSeconds, maxSeconds);
  const r = (rnd() + rnd()) / 2;
  return Math.round((lo + (hi - lo) * r) * 1000);
}

/** Typing time shown before a message of this length, 1.5 s up to 6 s. */
export function typingMs(length: number, rnd: () => number = Math.random): number {
  return Math.round(Math.min(6000, Math.max(1500, 800 + length * 25)) * (0.8 + rnd() * 0.4));
}

const normalise = (s: string) => s.toLowerCase().replace(/https?:\/\/\S+/g, " url ").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

function shingles(s: string, n = 3): Set<string> {
  const words = normalise(s).split(" ").filter(Boolean);
  if (words.length <= n) return new Set([words.join(" ")]);
  const out = new Set<string>();
  for (let i = 0; i <= words.length - n; i++) out.add(words.slice(i, i + n).join(" "));
  return out;
}

/** 0 (nothing in common) to 1 (same words): Jaccard similarity of three word shingles. */
export function similarity(a: string, b: string): number {
  const x = normalise(a), y = normalise(b);
  if (!x && !y) return 1;
  if (x === y) return 1;
  const A = shingles(a), B = shingles(b);
  let common = 0;
  for (const s of A) if (B.has(s)) common++;
  const union = A.size + B.size - common;
  return union ? common / union : 0;
}

/** Sort errors from the WhatsApp connection into those worth retrying shortly and those that are final. */
export function classifySendError(message: string): "transient" | "permanent" {
  return /connection (closed|lost)|timed out|timeout|not connected|socket|stream errored|rate-overlimit|ECONN|EAI_AGAIN/i.test(message) ? "transient" : "permanent";
}
