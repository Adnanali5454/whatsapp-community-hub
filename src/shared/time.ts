/** Time zone helpers shared by the server and the web app (Intl only, no libraries). */

/** Offset in minutes of `timeZone` from UTC at the given instant (positive east of Greenwich). */
export function tzOffsetMinutes(at: Date, timeZone: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** The instant at which the wall clock in `timeZone` shows this date and time. */
export function zonedToUtc(ymd: string, hhmm: string, timeZone: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - tzOffsetMinutes(new Date(guess), timeZone) * 60000;
  t = guess - tzOffsetMinutes(new Date(t), timeZone) * 60000; // second pass settles days with a clock change
  return new Date(t);
}

/** Calendar date (YYYY-MM-DD) and clock time (HH:MM) of an instant in `timeZone`. */
export function zonedParts(at: Date, timeZone: string): { ymd: string; hhmm: string; weekday: number } {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(String(p.weekday));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}`, weekday: wd };
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface PlanRule {
  /** first day, YYYY-MM-DD in the platform time zone */
  start: string;
  days: number;
  /** Monday = index 0 */
  weekdays: boolean[];
  times: string[];
}

export const MAX_PLAN_DAYS = 365;

/** Every send time of a plan, as UTC instants in order. A weekday filter and one or more times a day. */
export function planSlots(rule: PlanRule, timeZone: string): Date[] {
  const out: Date[] = [];
  const times = [...new Set(rule.times.filter(Boolean))].sort();
  for (let i = 0; i < Math.min(rule.days, MAX_PLAN_DAYS); i++) {
    const ymd = addDaysYmd(rule.start, i);
    const wd = (new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7;
    if (!rule.weekdays[wd]) continue;
    for (const t of times) out.push(zonedToUtc(ymd, t, timeZone));
  }
  return out;
}
