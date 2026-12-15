import { describe, expect, it } from "vitest";
import { addDaysYmd, planSlots, tzOffsetMinutes, zonedParts, zonedToUtc } from "../src/shared/time";

describe("time zones", () => {
  it("converts a wall clock time in India to UTC and back", () => {
    const d = zonedToUtc("2026-10-23", "10:30", "Asia/Kolkata");
    expect(d.toISOString()).toBe("2026-10-23T05:00:00.000Z");
    expect(zonedParts(d, "Asia/Kolkata")).toMatchObject({ ymd: "2026-10-23", hhmm: "10:30", weekday: 4 });
    expect(tzOffsetMinutes(d, "Asia/Kolkata")).toBe(330);
  });
  it("handles zones with daylight saving, on both sides of the change", () => {
    expect(zonedToUtc("2026-07-01", "09:00", "America/New_York").toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedToUtc("2026-12-01", "09:00", "America/New_York").toISOString()).toBe("2026-12-01T14:00:00.000Z");
  });
  it("adds days across month ends", () => {
    expect(addDaysYmd("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDaysYmd("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("plans", () => {
  const all = [true, true, true, true, true, true, true];
  it("makes one slot per day and time, in order", () => {
    const s = planSlots({ start: "2026-10-23", days: 3, weekdays: all, times: ["18:00", "10:00"] }, "Asia/Kolkata");
    expect(s.map((d) => d.toISOString())).toEqual([
      "2026-10-23T04:30:00.000Z", "2026-10-23T12:30:00.000Z", "2026-10-24T04:30:00.000Z", "2026-10-24T12:30:00.000Z", "2026-10-25T04:30:00.000Z", "2026-10-25T12:30:00.000Z",
    ]);
  });
  it("honours the weekday filter (Monday is index 0)", () => {
    const monWed = [true, false, true, false, false, false, false];
    const s = planSlots({ start: "2026-10-26", days: 14, weekdays: monWed, times: ["09:00"] }, "UTC"); // 26 Oct 2026 is a Monday
    expect(s.map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-10-26", "2026-10-28", "2026-11-02", "2026-11-04"]);
  });
  it("makes 50 days of two posts a day", () => {
    expect(planSlots({ start: "2026-11-01", days: 50, weekdays: all, times: ["10:00", "17:00"] }, "Asia/Kolkata")).toHaveLength(100);
  });
});
