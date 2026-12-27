import { describe, expect, it } from "vitest";
import mongoose from "mongoose";
import { fixedMoney, fixedMoneyNote } from "@/lib/fixedMoney";

// #93: which opened bills change their title and note only, for the edit sheet
// (ids as text) and for PATCH /api/bills/[billId] (ids as stored).
const user = { userId: "u1" };
const fee = [{ kind: "fee" }];

describe("fixedMoney", () => {
  it.each<[string, Parameters<typeof fixedMoney>[0], ReturnType<typeof fixedMoney>]>([
    ["equal with lines", { splitType: "equal", participants: [user], chargeLines: fee }, "charges"],
    ["percent with lines", { splitType: "percentage", participants: [user], chargeLines: fee }, "charges"],
    ["by item with lines", { splitType: "personal", participants: [user], chargeLines: fee }, "charges"],
    ["equal, whole baht only", { splitType: "equal", participants: [user], wholeBaht: true }, "charges"],
    ["lines and a Guest", { splitType: "equal", participants: [user, { kind: "guest", guestId: "g1" }], chargeLines: fee }, "guests"],
    ["a Guest, no lines", { splitType: "equal", participants: [user, { kind: "guest", guestId: "g1" }] }, "guests"],
    ["a Guest row without a kind", { splitType: "equal", participants: [user, { guestId: { _id: "g1" } }] }, "guests"],
    ["a Guest row as stored, without a kind", { splitType: "equal", participants: [user, { guestId: new mongoose.Types.ObjectId() }] }, "guests"],
    ["a place kept for a Guest", { splitType: "equal", participants: [user, { kind: "guest_placeholder" }] }, "guests"],
    ["by item, no lines", { splitType: "personal", participants: [user] }, "by_item"],
    ["equal, no lines", { splitType: "equal", participants: [user] }, null],
    ["percent, no lines, the option off", { splitType: "percentage", participants: [{ ...user, guestId: "" }], chargeLines: [], wholeBaht: false }, null],
  ])("%s", (_name, bill, reason) => {
    expect(fixedMoney(bill)).toBe(reason);
  });
});

describe("fixedMoneyNote", () => {
  const PICKED = "ยอดของแต่ละคนผูกกับรายการที่เลือกตอนสร้าง";
  it.each([
    ["guests", "personal", true],
    ["guests", "equal", false],
    ["guests", "percentage", false],
    ["by_item", "personal", true],
  ] as const)("%s, %s: says the amounts follow the picked items: %s", (reason, splitType, says) => {
    const note = fixedMoneyNote(reason, splitType);
    expect(note.includes(PICKED)).toBe(says);
    expect(note).toContain("แก้ได้เฉพาะชื่อบิลและหมายเหตุ");
    expect(note.endsWith("ถ้ารายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่")).toBe(true);
  });
});
