import { describe, expect, it } from "vitest";
import { bangkokDayKey, formatThaiDate, timeAgo } from "@/lib/dates";

describe("bangkokDayKey", () => {
  it("is the day in Bangkok, not in UTC", () => {
    // 18:30 UTC on 1 Dec is 01:30 on 2 Dec in Bangkok (UTC+7).
    expect(bangkokDayKey("2026-12-01T18:30:00.000Z")).toBe("2026-12-02");
    // 16:59 UTC is still 23:59 on the same Bangkok day.
    expect(bangkokDayKey("2026-12-01T16:59:00.000Z")).toBe("2026-12-01");
  });

  it("is empty for a missing or broken date", () => {
    expect(bangkokDayKey(null)).toBe("");
    expect(bangkokDayKey("not a date")).toBe("");
  });
});

describe("formatThaiDate", () => {
  it("uses the Buddhist year and the Bangkok day", () => {
    const text = formatThaiDate("2026-12-01T18:30:00.000Z");
    expect(text).toContain("2569");
    expect(text.startsWith("2 ")).toBe(true);
  });

  it("shows a dash for a missing date", () => {
    expect(formatThaiDate(undefined)).toBe("-");
  });
});

describe("timeAgo", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");

  it("counts minutes, hours and days", () => {
    expect(timeAgo("2026-12-02T09:59:40.000Z", now)).toBe("เมื่อสักครู่");
    expect(timeAgo("2026-12-02T09:55:00.000Z", now)).toBe("5 นาทีที่แล้ว");
    expect(timeAgo("2026-12-02T07:00:00.000Z", now)).toBe("3 ชั่วโมงที่แล้ว");
    expect(timeAgo("2026-11-29T10:00:00.000Z", now)).toBe("3 วันที่แล้ว");
  });

  it("shows the date once it is older than a week", () => {
    expect(timeAgo("2026-11-01T10:00:00.000Z", now)).toContain("2569");
  });

  it("treats a moment in the future as just now", () => {
    expect(timeAgo("2026-12-02T10:05:00.000Z", now)).toBe("เมื่อสักครู่");
  });
});
