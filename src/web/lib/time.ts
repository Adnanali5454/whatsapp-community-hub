import { zonedParts, zonedToUtc } from "../../shared/time";
export { addDaysYmd, planSlots, zonedParts, zonedToUtc } from "../../shared/time";

/** "10 Nov, 14:30" in the platform time zone. */
export function fmt(iso: string | null | undefined, tz: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }): string {
  return iso ? new Intl.DateTimeFormat("en-IN", { timeZone: tz, ...opts }).format(new Date(iso)) : "";
}
export const fmtDate = (iso: string | null | undefined, tz: string) => fmt(iso, tz, { day: "numeric", month: "short", year: "numeric" });
export const fmtTime = (iso: string | null | undefined, tz: string) => fmt(iso, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Value for <input type="datetime-local"> showing this instant in the platform time zone. */
export function toInput(iso: string | Date, tz: string): string {
  const p = zonedParts(typeof iso === "string" ? new Date(iso) : iso, tz);
  return `${p.ymd}T${p.hhmm}`;
}
/** The instant a <input type="datetime-local"> value means in the platform time zone. */
export function fromInput(value: string, tz: string): Date {
  const [d, t] = value.split("T");
  return zonedToUtc(d, t || "00:00", tz);
}

export const ago = (iso: string | null | undefined): string => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
