import { describe, expect, it } from "vitest";
import { classifySendError, dailyLimitFor, inQuietHours, quietEndAfter, randomGapMs, similarity, typingMs } from "../src/worker/safety";

const IST = "Asia/Kolkata";
const at = (iso: string) => new Date(iso);

describe("quiet hours", () => {
  it("handles a window that wraps midnight, in the platform time zone", () => {
    // 22:30 IST = 17:00 UTC
    expect(inQuietHours(at("2026-10-23T17:00:00Z"), "22:00", "07:00", IST)).toBe(true);
    // 08:00 IST = 02:30 UTC
    expect(inQuietHours(at("2026-10-23T02:30:00Z"), "22:00", "07:00", IST)).toBe(false);
    // 03:00 IST = 21:30 UTC previous day
    expect(inQuietHours(at("2026-10-22T21:30:00Z"), "22:00", "07:00", IST)).toBe(true);
    expect(inQuietHours(at("2026-10-23T09:00:00Z"), "09:00", "09:00", IST)).toBe(false);
  });
  it("finds when the quiet window ends", () => {
    const end = quietEndAfter(at("2026-10-23T17:00:00Z"), "22:00", "07:00", IST); // 22:30 IST
    expect(end.toISOString()).toBe("2026-10-24T01:30:00.000Z"); // 07:00 IST
  });
});

describe("warm-up", () => {
  const base = { warmupEnabled: true, warmupDays: 10, startDaily: 3, normal: 20 };
  it("starts low and ramps to the normal limit", () => {
    const linked = at("2026-10-01T00:00:00Z");
    expect(dailyLimitFor({ ...base, linkedAt: linked, now: at("2026-10-01T06:00:00Z") })).toBe(3);
    const mid = dailyLimitFor({ ...base, linkedAt: linked, now: at("2026-10-06T00:00:00Z") });
    expect(mid).toBeGreaterThan(3);
    expect(mid).toBeLessThan(20);
    expect(dailyLimitFor({ ...base, linkedAt: linked, now: at("2026-10-11T00:00:00Z") })).toBe(20);
  });
  it("never exceeds the normal limit and can be switched off", () => {
    expect(dailyLimitFor({ ...base, normal: 2, linkedAt: at("2026-10-01T00:00:00Z"), now: at("2026-10-01T00:00:00Z") })).toBe(2);
    expect(dailyLimitFor({ ...base, warmupEnabled: false, linkedAt: at("2026-10-01T00:00:00Z"), now: at("2026-10-01T00:00:00Z") })).toBe(20);
    expect(dailyLimitFor({ ...base, linkedAt: null, now: new Date() })).toBe(20);
  });
});

describe("timing", () => {
  it("random gaps stay inside the range and vary", () => {
    const gaps = Array.from({ length: 200 }, () => randomGapMs(45, 120));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(45_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(120_000);
    expect(new Set(gaps).size).toBeGreaterThan(50);
    expect(randomGapMs(10, 10)).toBe(10_000);
  });
  it("typing time grows with the message and stays bounded", () => {
    expect(typingMs(10, () => 0.5)).toBeLessThan(typingMs(200, () => 0.5));
    expect(typingMs(100000, () => 1)).toBeLessThanOrEqual(7200);
    expect(typingMs(0, () => 0)).toBeGreaterThanOrEqual(1200);
  });
});

describe("duplicate detection", () => {
  it("flags the same text, ignoring case, punctuation and links", () => {
    expect(similarity("Join us Friday at 6pm! Link: https://a.example/x", "join us friday at 6pm link https://b.example/y")).toBeGreaterThan(0.9);
  });
  it("does not flag different posts", () => {
    expect(similarity("Join us on Friday for the product demo with the founders", "Tips for running a smooth event check in desk and queue")).toBeLessThan(0.2);
  });
  it("scores a small edit below an exact match", () => {
    const a = "Our next meetup is on Saturday at the community hall, bring a friend and enjoy snacks";
    const b = "Our next meetup is on Sunday at the community hall, bring a friend and enjoy snacks";
    const s = similarity(a, b);
    expect(s).toBeLessThan(1);
    expect(s).toBeGreaterThan(0.4);
  });
});

describe("error classes", () => {
  it("retries connection trouble but not refusals", () => {
    expect(classifySendError("Connection Closed")).toBe("transient");
    expect(classifySendError("Timed Out")).toBe("transient");
    expect(classifySendError("WhatsApp refused the message (420)")).toBe("permanent");
  });
});
