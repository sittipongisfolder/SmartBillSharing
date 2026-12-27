import { describe, expect, it } from "vitest";
import { bangkokDayRange, bangkokStartOfDay, csvCell, toInt } from "@/lib/adminQuery";

describe("toInt", () => {
  it("reads a whole number", () => {
    expect(toInt("3", 1)).toBe(3);
    expect(toInt("2.9", 1)).toBe(2);
  });

  it("uses the fallback for a missing, empty or non-number value", () => {
    expect(toInt(null, 25)).toBe(25);
    expect(toInt("", 25)).toBe(25);
    expect(toInt("abc", 25)).toBe(25);
  });
});

describe("bangkokStartOfDay", () => {
  it("is midnight in Bangkok, 17:00 UTC the day before", () => {
    expect(bangkokStartOfDay(new Date("2026-12-02T10:00:00Z")).toISOString()).toBe("2026-12-01T17:00:00.000Z");
  });

  it("has already moved to the next day after 17:00 UTC", () => {
    expect(bangkokStartOfDay(new Date("2026-12-02T17:30:00Z")).toISOString()).toBe("2026-12-02T17:00:00.000Z");
  });
});

describe("bangkokDayRange", () => {
  it("covers the whole Bangkok day when from and to are the same day", () => {
    const r = bangkokDayRange("2026-12-02", "2026-12-02");
    expect(r?.$gte?.toISOString()).toBe("2026-12-01T17:00:00.000Z");
    expect(r?.$lt?.toISOString()).toBe("2026-12-02T17:00:00.000Z");
  });

  it("takes only one end when only one is given", () => {
    expect(bangkokDayRange("", "2026-12-02")).toEqual({ $lt: new Date("2026-12-02T17:00:00.000Z") });
  });

  it("ignores values in another shape or a day that does not exist", () => {
    expect(bangkokDayRange("02/12/2026", "2026-13-45")).toBeNull();
    expect(bangkokDayRange("2026-02-30", "2026-02-29")).toBeNull();
  });

  it("accepts 29 February in a leap year", () => {
    expect(bangkokDayRange("2028-02-29", "")?.$gte?.toISOString()).toBe("2028-02-28T17:00:00.000Z");
  });
});

describe("csvCell", () => {
  it("quotes text and doubles quotes inside it", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it("stops a cell from running as a formula", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell("-5")).toBe(`"'-5"`);
    expect(csvCell("@x")).toBe(`"'@x"`);
  });

  it("writes nothing for null and JSON for objects", () => {
    expect(csvCell(null)).toBe('""');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });
});
