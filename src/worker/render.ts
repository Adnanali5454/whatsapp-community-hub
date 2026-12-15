import { zonedParts } from "../shared/time";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const VARIABLES = ["group", "date", "weekday", "month", "time"] as const;

/**
 * Fill {{group}}, {{date}} (24 October), {{weekday}} (Friday), {{month}} (October) and {{time}} (18:00) in a post, using the group it goes to and
 * the send time in the platform time zone. Unknown {{names}} are left as typed so a typo is visible, not silently removed.
 */
export function renderBody(body: string, ctx: { group: string; at: Date; timeZone: string }): string {
  if (!body.includes("{{")) return body;
  const p = zonedParts(ctx.at, ctx.timeZone);
  const [y, m, d] = p.ymd.split("-").map(Number);
  void y;
  const values: Record<string, string> = { group: ctx.group, date: `${d} ${MONTHS[m - 1]}`, weekday: WEEKDAYS[p.weekday], month: MONTHS[m - 1], time: p.hhmm };
  return body.replace(/\{\{\s*([a-z]+)\s*\}\}/gi, (whole, name: string) => values[name.toLowerCase()] ?? whole);
}
