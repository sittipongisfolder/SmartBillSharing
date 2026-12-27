import { describe, expect, it } from "vitest";
import { draftState, expiryText } from "@/lib/client/draftSummary";

const now = new Date("2026-12-27T12:00:00Z");
const inMinutes = (n: number) => new Date(now.getTime() + n * 60_000).toISOString();

describe("a draft on the home page (#133)", () => {
  it.each([
    [inMinutes(24 * 60), "หมดอายุใน 24 ชั่วโมง"],
    [inMinutes(24 * 60 - 1), "หมดอายุใน 23 ชั่วโมง"],
    [inMinutes(60), "หมดอายุใน 1 ชั่วโมง"],
    [inMinutes(59), "หมดอายุในไม่ถึง 1 ชั่วโมง"],
    [null, ""],
    ["not a date", ""],
  ])("%s expires: %s", (at, text) => expect(expiryText(at, now)).toBe(text));

  it.each([
    [{ hasDeleted: true, waitingGuests: 2, people: 4 }, "มีคนที่ลบบัญชีไปแล้ว ต้องนำออกก่อนจึงเปิดบิลได้"],
    [{ hasDeleted: false, waitingGuests: 2, people: 4 }, "รอ Guest เข้าร่วม 2 คน"],
    [{ hasDeleted: false, waitingGuests: 0, people: 3 }, "ร่วมบิล 3 คน"],
    [{ hasDeleted: false, waitingGuests: 0, people: 1 }, "ยังไม่ได้เลือกคนร่วมบิล"],
  ])("%o says %s", (draft, text) => expect(draftState(draft)).toBe(text));
});
