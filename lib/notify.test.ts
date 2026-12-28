import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// #94, seam 4 of spec #86: the text of every notice that states a Share. The
// senders and the database are real; the LINE call is the global fetch, stubbed,
// so each test reads what each person would have been sent. The texts under
// "without Charge lines" were written against the code before #94.
vi.hoisted(() => {
  process.env.PUBLIC_APP_URL = "https://app.example.com";
});

import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { type Parts, byItem, lines } from "@/test/chargeBills";
import * as t from "@/test/payAgain";
import {
  notifyBillAddedYou,
  notifyBillClosed,
  notifyBillCreatedOwner,
  notifyBillStatusChanged,
  notifyBillUpdated,
  notifyGuestPaidToOwner,
} from "@/lib/notify";
import { GET as dailySummary } from "@/app/api/cron/daily-unpaid-summary/route";

const LINE_TEXT_LIMIT = 5000; // UTF-16 code units, which is what String.length counts

/** The text each person was sent, in the order sent. */
const sent: Array<[to: string, text: string]> = [];
const textTo = (who: string) => sent.find(([to]) => to === who)?.[1] ?? "";

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  sent.length = 0;
  vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "test-token");
  vi.stubEnv("CRON_SECRET", "test-cron-secret");
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    if (!String(url).startsWith("https://api.line.me/")) throw new Error(`unexpected network call to ${url}`);
    const { to, messages } = JSON.parse(init.body);
    sent.push([to, messages[0].text]);
    return { ok: true, text: async () => "" };
  });
  await clearTestMongo();
  await t.seedPeople();
  for (const [_id, name] of [[t.olive, "Olive"], [t.ann, "Ann"], [t.bob, "Bob"]] as const) {
    await t.db().collection("users").updateOne({ _id }, { $set: { line: { userId: name, linkedAt: t.LONG_AGO }, lineNotifyEnabled: true } });
  }
});

const billId = t.billId;
const added = () => notifyBillAddedYou({ billId, actorUserId: t.olive });
const created = () => notifyBillCreatedOwner({ billId, ownerUserId: t.olive });
const updated = () => notifyBillUpdated({ billId, actorUserId: t.olive, hint: "ชื่อบิล" });
/** Somebody else's edit, so the Owner is told too. No page can do this today. */
const updatedByAnn = () => notifyBillUpdated({ billId, actorUserId: t.ann, hint: "ชื่อบิล" });
const markedPaid = () => notifyBillStatusChanged({ billId, targetUserId: t.ann, actorUserId: t.olive, action: "paid" });
const slipSent = () => notifyBillStatusChanged({ billId, targetUserId: t.ann, actorUserId: t.ann, action: "slip_uploaded" });
const guestPaid = () => notifyGuestPaidToOwner({ billId, guestId: t.guest, guestName: "Gus", action: "paid" });
const closed = () => notifyBillClosed({ billId });
const summary = () =>
  dailySummary(new Request("http://localhost/x", { headers: { authorization: "Bearer test-cron-secret" } }));

const LINKS = "เปิดบิลนี้: \nถ้ายังไม่ได้ล็อกอิน:";

describe("a bill without Charge lines: each text is the one from before them", () => {
  /** Olive paid the shop, Ann sent 40 of her 100, Bob paid, Gus is a Guest. */
  const store = (over: Record<string, unknown> = {}) =>
    t.storeBill([t.row.olive(), t.row.ann({ paidAmount: 40 }), t.row.bob(t.paid()), t.row.guest()], over);
  const HEAD = "บิล: Dinner\nยอดรวม: ฿400.00 | คน: 4 | จ่ายแล้ว: 2/4\n";
  const PENDING = "สถานะบิล: กำลังรอตรวจสอบ";
  const paidDetail = `${HEAD}ยอดของคุณ: ฿100.00 (จ่ายแล้ว)\n${PENDING}`;
  const unpaidDetail = `${HEAD}ยอดของคุณ: ฿100.00 (ยังไม่จ่าย)\n${PENDING}`;

  it.each<[string, () => Promise<unknown>, Array<[string, string]>]>([
    ["added to the bill", added, [
      ["Ann", `🧾 คุณถูกเพิ่มเข้าบิลใหม่\nโดย: Olive\n\n${unpaidDetail}\n\n${LINKS}`],
      ["Bob", `🧾 คุณถูกเพิ่มเข้าบิลใหม่\nโดย: Olive\n\n${paidDetail}\n\n${LINKS}`],
    ]],
    ["the Owner's list", created, [
      ["Olive", `✅ สร้างบิลสำเร็จ\nบิล: Dinner\n\nลูกบิลและยอด:\n1. Ann: ฿100.00\n2. Bob: ฿100.00\n3. Gus: ฿100.00\n\n${HEAD}${PENDING}\n\n${LINKS}`],
    ]],
    ["bill edited", updated, [
      ["Ann", `✏️ บิลถูกแก้ไข\nรายละเอียด: ชื่อบิล\n\n${unpaidDetail}\n\nเปิดบิลนี้:`],
      ["Bob", `✏️ บิลถูกแก้ไข\nรายละเอียด: ชื่อบิล\n\n${paidDetail}\n\nเปิดบิลนี้:`],
    ]],
    ["bill edited by somebody else", updatedByAnn, [
      ["Olive", `✏️ บิลของคุณถูกแก้ไขโดย Ann\nรายละเอียด: ชื่อบิล\n\n${HEAD}${PENDING}\n\nเปิดบิลนี้:`],
      ["Bob", `✏️ บิลถูกแก้ไข\nรายละเอียด: ชื่อบิล\n\n${paidDetail}\n\nเปิดบิลนี้:`],
    ]],
    ["marked paid, to the person", markedPaid, [
      ["Ann", `🔔 สถานะของคุณถูกอัปเดต\nผู้จ่าย: Ann\nเหตุการณ์: ยืนยันจ่าย\n\n${unpaidDetail}\n\nเปิดบิลนี้:`],
    ]],
    ["slip sent, to the Owner", slipSent, [
      ["Olive", `📌 อัปเดตสถานะในบิล\nผู้จ่าย: Ann\nผู้ทำรายการ: Ann\nเหตุการณ์: อัปโหลดสลิป\n\n${paidDetail}\n\nเปิดบิลนี้:`],
    ]],
    ["a Guest paid, to the Owner", guestPaid, [
      ["Olive", `📌 อัปเดตสถานะในบิล\nผู้จ่าย: Gus\nผู้ทำรายการ: Gus\nเหตุการณ์: ยืนยันจ่าย\n\n${HEAD}${PENDING}\n\nเปิดบิลนี้:`],
    ]],
  ])("%s", async (_name, send, expected) => {
    await store();
    await send();
    expect(sent).toEqual(expected);
  });

  it("bill closed", async () => {
    await t.storeBill([t.row.olive(), t.row.ann(t.paid())]);
    await closed();
    const text = "✅ บิลปิดแล้ว (ทุกคนจ่ายครบ)\n\nบิล: Dinner\nยอดรวม: ฿200.00 | คน: 2 | จ่ายแล้ว: 2/2\nยอดของคุณ: ฿100.00 (จ่ายแล้ว)\nสถานะบิล: ปิดบิลแล้ว\n\nเปิดบิลนี้:";
    expect(sent).toEqual([["Olive", text], ["Ann", text]]);
  });

  it("a bill with whole-baht rounding only has no lines either", async () => {
    const parts = (items: number, rounding: number): Parts => ({ items, lines: [], rounding });
    await t.storeBill(
      [t.row.olive({ amount: 100.5, parts: parts(100.25, 0.25) }), t.row.ann({ amount: 100, parts: parts(100.25, -0.25) })],
      { chargeLines: [], wholeBaht: true },
    );
    await added();
    expect(sent).toEqual([
      ["Ann", `🧾 คุณถูกเพิ่มเข้าบิลใหม่\nโดย: Olive\n\nบิล: Dinner\nยอดรวม: ฿200.50 | คน: 2 | จ่ายแล้ว: 1/2\nยอดของคุณ: ฿100.00 (ยังไม่จ่าย)\nสถานะบิล: ยังไม่ปิดบิล\n\n${LINKS}`],
    ]);
  });

  it("a title and a name longer than any page takes stay whole", async () => {
    await t.db().collection("users").updateOne({ _id: t.olive }, { $set: { name: "ก".repeat(300) } });
    await store({ title: "ข".repeat(300) });
    await added();
    expect(textTo("Ann")).toContain(`โดย: ${"ก".repeat(300)}\n\nบิล: ${"ข".repeat(300)}\n`);
  });
});

/** The reference case of the spec: Olive 542.99, Ann 331.12, Bob 225.19. */
const [oliveRow, annRow, bobRow] = byItem().participants.map(({ amount, parts }) => ({ amount, parts }));
const storeWithLines = (ann: Partial<t.Row> = {}, bob: Partial<t.Row> = {}, over: Record<string, unknown> = {}) =>
  t.storeBill([t.row.olive(oliveRow), t.row.ann({ ...annRow, ...ann }), t.row.bob({ ...bobRow, ...bob })], {
    splitType: "personal", chargeLines: lines, wholeBaht: false, ...over,
  });

describe("the daily unpaid summary", () => {
  const threeDays = () => new Date(Date.now() - 3 * 86_400_000 - 60_000);
  const subscribe = () => t.db().collection("notificationsettings").insertOne({ userId: t.ann, dailySummaryEnabled: true });
  // The heading is the week's since #166; the figures are as before #94.
  const text = (due: string) => `สรุปยอดค้างประจำสัปดาห์\nคุณค้างจ่าย 1 บิล\nยอดรวม ${due} บาท\nค้างสูงสุด 3 วัน`;

  it.each<[string, () => Promise<unknown>, string]>([
    ["without lines", () => t.storeBill([t.row.olive(), t.row.ann()], { createdAt: threeDays() }), "100.00"],
    ["with lines, part of the Share paid", () => storeWithLines({ paidAmount: 100 }, {}, { createdAt: threeDays() }), "231.12"],
  ])("has the figures from before #94: %s", async (_name, store, due) => {
    // A Monday afternoon in Bangkok: the one day the summary goes to LINE.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-28T09:00:00Z") });
    await store();
    await subscribe();
    await summary();
    vi.useRealTimers();
    expect(sent).toEqual([["Ann", text(due)]]);
  });
});

const PARTS = {
  Olive: "ยอดของคุณ: ฿542.99 (จ่ายแล้ว)\n• รายการ: ฿500.00\n• ส่วนลด: -฿50.00\n• ค่าบริการ 10%: ฿45.00\n• VAT 7%: ฿34.65\n• ค่าส่ง: ฿13.34\nสถานะบิล:",
  Ann: "ยอดของคุณ: ฿331.12 (ยังไม่จ่าย)\n• รายการ: ฿300.00\n• ส่วนลด: -฿30.00\n• ค่าบริการ 10%: ฿27.00\n• VAT 7%: ฿20.79\n• ค่าส่ง: ฿13.33\nสถานะบิล:",
  Bob: "ยอดของคุณ: ฿225.19 (ยังไม่จ่าย)\n• รายการ: ฿200.00\n• ส่วนลด: -฿20.00\n• ค่าบริการ 10%: ฿18.00\n• VAT 7%: ฿13.86\n• ค่าส่ง: ฿13.33\nสถานะบิล:",
};

const satang = (baht: string) => Math.round(Number(baht.replace(/[฿,]/g, "")) * 100);
/** The Share a text states and what its listed parts sum to, in satang. */
function sharedAndListed(text: string) {
  const share = satang(/^ยอดของคุณ: (\S+)/m.exec(text)![1]);
  const parts = [...text.matchAll(/^• .*: (-?฿[\d,.]+)$/gm)].map((m) => satang(m[1]));
  return { share, count: parts.length, sum: parts.reduce((a, b) => a + b, 0) };
}

describe("a bill with Charge lines", () => {
  type Name = keyof typeof PARTS;
  const PAID = { paymentStatus: "paid", paidAt: t.LONG_AGO };

  it.each<[string, () => Promise<unknown>, Name[], boolean]>([
    ["added to the bill", added, ["Ann", "Bob"], false],
    ["bill edited", updated, ["Ann", "Bob"], false],
    ["marked paid, to the person", markedPaid, ["Ann"], false],
    ["slip sent, to the Owner about their own Share", slipSent, ["Olive"], false],
    ["bill closed", closed, ["Olive", "Ann", "Bob"], true],
  ])("%s: each reader gets the parts of their own Share, and no one else's", async (_name, send, readers, allPaid) => {
    await (allPaid ? storeWithLines(PAID, PAID) : storeWithLines());
    await send();
    for (const reader of readers) {
      const text = textTo(reader);
      expect(text).toContain(allPaid ? PARTS[reader].replace("ยังไม่จ่าย", "จ่ายแล้ว") : PARTS[reader]);
      const { share, count, sum } = sharedAndListed(text);
      expect([count, sum]).toEqual([5, share]);
      // Every amount of the others that is not also the reader's own is absent.
      const amounts = (name: Name) => PARTS[name].match(/฿[\d.]+/g)!;
      const foreign = (Object.keys(PARTS) as Name[]).flatMap(amounts).filter((a) => !amounts(reader).includes(a));
      expect(foreign.length).toBeGreaterThan(5);
      expect(foreign.filter((a) => text.includes(a))).toEqual([]);
    }
  });

  it("the texts that state no Share of the reader hold no parts", async () => {
    await storeWithLines();
    await created();
    await updatedByAnn();
    await guestPaid();
    const toOlive = sent.filter(([to]) => to === "Olive").map(([, text]) => text);
    expect(toOlive).toHaveLength(3);
    expect(toOlive[0]).toContain("ลูกบิลและยอด:\n1. Ann: ฿331.12\n2. Bob: ฿225.19\n\n");
    for (const text of toOlive) expect(text).not.toContain("•");
  });

  it("after a part payment the notice states the whole Share, and the parts sum to it", async () => {
    await storeWithLines({ paidAmount: 100 });
    await added();
    expect(textTo("Ann")).toContain(PARTS.Ann);
    expect(textTo("Ann")).not.toContain("231.12");
  });

  it("whole-baht rounding is one of the parts", async () => {
    await storeWithLines({ amount: 331, parts: { ...annRow.parts!, rounding: -0.12 } }, {}, { wholeBaht: true });
    await added();
    expect(textTo("Ann")).toContain("• ค่าส่ง: ฿13.33\n• ปัดเศษ: -฿0.12\nสถานะบิล:");
    expect(sharedAndListed(textTo("Ann"))).toEqual({ share: 33100, count: 6, sum: 33100 });
  });

  it.each<[string, unknown]>([
    ["missing", undefined],
    ["a satang off the Share", { items: 300.01, lines: annRow.parts!.lines }],
    ["for another number of lines", { items: 331.12, lines: [] }],
  ])("states the Share alone when the parts are %s", async (_name, parts) => {
    await storeWithLines({ parts });
    await added();
    expect(textTo("Ann")).toContain("ยอดของคุณ: ฿331.12 (ยังไม่จ่าย)\nสถานะบิล:");
    expect(textTo("Bob")).toContain(PARTS.Bob);
  });
});

describe("LINE's limit for one text", () => {
  // The most a bill can hold: ten lines, the adjustment, the rounding, every
  // name at its stored maximum, and amounts of six digits.
  const longLines = Array.from({ length: 10 }, (_, i) => ({
    kind: i < 5 ? "food_discount" : "service_charge", name: `${i}`.padEnd(40, "ก"), value: 10.25, unit: "percent", rule: "in_proportion", amount: 100_000,
  }));
  const parts: Parts = { items: 500_000.5, lines: [...Array(5).fill(-100_000), ...Array(5).fill(100_000), -0.25], rounding: -0.25 };
  const storeLongest = (title: string) =>
    t.storeBill([t.row.olive, t.row.ann].map((person) => person({ name: "น".repeat(80), amount: 500_000, parts })), {
      splitType: "personal", title, wholeBaht: true, chargeLines: [...longLines, { kind: "adjustment", name: "ปรับยอด", value: -0.25, unit: "baht", amount: -0.25 }],
    });
  const rename = (name: string) => t.db().collection("users").updateMany({}, { $set: { name } });
  const all: Array<[string, () => Promise<unknown>]> = [["added", added], ["edited", updated], ["marked paid", markedPaid], ["slip sent", slipSent]];

  it.each(all)("the longest honest notice fits, uncut: %s", async (_name, send) => {
    await rename("ช".repeat(60));
    await storeLongest("ข".repeat(120));
    await send();
    expect(sent.length).toBeGreaterThan(0);
    for (const [, text] of sent) {
      expect(text.length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
      expect(text).toContain(`บิล: ${"ข".repeat(120)}\n`);
      expect(text).not.toContain("…");
    }
    const reader = send === slipSent ? "Olive" : "Ann";
    expect(sharedAndListed(textTo(reader))).toEqual({ share: 50_000_000, count: 13, sum: 50_000_000 });
  });

  // No stored maximum: the title an Admin's request sets, and the name of an old account.
  it("a title and a name without a stored maximum are cut, and no amount is", async () => {
    await rename("😀".repeat(3000));
    await storeLongest(`x${"😀".repeat(3000)}`);
    await added();
    const text = textTo("Ann");
    expect(text.length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
    expect(text.isWellFormed()).toBe(true);
    expect(text).toMatch(/^บิล: x(😀)+…$/mu);
    expect(text).toMatch(/^โดย: (😀)+…$/mu);
    expect(sharedAndListed(text)).toEqual({ share: 50_000_000, count: 13, sum: 50_000_000 });
  });

  it("the Owner's list of a full bill fits, with every amount", async () => {
    const rows = Array.from({ length: 49 }, (_, i) =>
      t.row.guest({ _id: new mongoose.Types.ObjectId(), guestId: new mongoose.Types.ObjectId(), name: `${i + 1}-`.padEnd(80, "น"), amount: 100_000 }));
    await t.storeBill([t.row.olive({ amount: 100_000 }), ...rows], { title: "ข".repeat(120), chargeLines: longLines });
    await created();
    const text = textTo("Olive");
    expect(text.length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
    expect(text.match(/^\d+\. .+: ฿100,000\.00$/gmu)).toHaveLength(49);
  });

  it.each<[string, () => Promise<unknown>]>([["the Owner's list", created], ["edited", updatedByAnn], ["a Guest paid", guestPaid]])(
    "a title without a stored maximum is cut for the Owner too: %s",
    async (_name, send) => {
      await storeWithLines({}, {}, { title: "ข".repeat(5000) });
      await send();
      expect(textTo("Olive")).toContain(`บิล: ${"ข".repeat(119)}…\n`);
      expect(textTo("Olive").length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
    },
  );

  it("the name of the one who paid is cut too, in the notice to the Owner", async () => {
    await rename("ช".repeat(6000));
    await storeWithLines();
    await slipSent();
    expect(textTo("Olive").length).toBeLessThanOrEqual(LINE_TEXT_LIMIT);
    expect(textTo("Olive")).toContain(PARTS.Olive);
  });
});
