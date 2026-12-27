import { describe, expect, it } from "vitest";
import type { OcrItem } from "@/lib/ocrItems";
import { readToFormPatch } from "./ocrAccept";
import { formReducer, initialFormState } from "./formState";
import { chargeLabel, reviewBill, reviewRows, tickedRows, totalSource, withCharges, withUnreadDish, type OcrRead } from "./ocrReview";
import { computeBill } from "./shares";
import { resolveTotal } from "./total";

// The read of the approved mock's receipt (frame B4): 160 + 220 + 60 + 105 = 545,
// plus a 54.50 service charge line the person leaves unticked; OCR's own total 599.50.
const ITEMS: OcrItem[] = [
  { name: "ข้าวผัดกุ้ง", qty: 2, unit_price: 80, line_total: 160 },
  { name: "ต้มยำกุ้ง", qty: 1, unit_price: 220, line_total: 220 },
  { name: "ส้มตำไทย", qty: 1, unit_price: 60, line_total: 60 },
  { name: "ชาเย็น", qty: 3, unit_price: 35, line_total: 105 },
  { name: "ค่าบริการ 10%", qty: 1, unit_price: 54.5, line_total: 54.5 },
];
const READ: OcrRead = { title: "ครัวคุณยาย สาขาสยาม", items: ITEMS, charges: [], printedTotal: 599.5, printedItemsTotal: null, rawText: "" };

let n = 0;
const newId = () => `id${++n}`;

describe("the review sheet's rows", () => {
  it("ticks every item except a service charge, VAT or total line", () => {
    const rows = reviewRows(READ.items, newId);
    expect(rows.map((r) => r.checked)).toEqual([true, true, true, true, false]);
    expect(rows[0].row).toMatchObject({ name: "ข้าวผัดกุ้ง", qty: "2", price: "80" });
  });

  it("uses the printed total, and says what the ticked rows lack (545.00 against 599.50)", () => {
    const rows = reviewRows(READ.items, newId);
    expect(totalSource(rows, READ)).toBe("receipt");
    expect(reviewBill(rows, READ, "receipt")).toEqual({ count: 4, itemsTotal: 545, lines: [{ name: "ปรับยอด", amount: 54.5 }], total: 599.5, missing: 54.5, missingFood: null });
    expect(reviewBill(rows, READ, "items")).toEqual({ count: 4, itemsTotal: 545, lines: [], total: 545, missing: 54.5, missingFood: null });
  });

  it("follows the rows when the receipt printed no total", () => {
    const read = { ...READ, printedTotal: null };
    const rows = reviewRows(READ.items, newId);
    expect(totalSource(rows, read)).toBe("items");
    expect(reviewBill(rows, read, "receipt")).toMatchObject({ total: 545, missing: 0 });
  });

  it("follows the rows once a dish is taken off, but not when only the service charge row is off", () => {
    const rows = reviewRows(READ.items, newId);
    rows[1] = { ...rows[1], checked: false };
    expect(totalSource(rows, READ)).toBe("items");
  });

  it("follows an edited quantity and unit price", () => {
    const rows = reviewRows(READ.items, newId);
    rows[0] = { ...rows[0], row: { ...rows[0].row, qty: "3", price: "85.50" } };
    expect(reviewBill(rows, READ, "items").itemsTotal).toBe(256.5 + 220 + 60 + 105);
  });

  it("reads a unit price to whole satang and never as NaN", () => {
    const rows = reviewRows([{ name: "x", qty: 1, unit_price: 33.333, line_total: 33.33 }, { name: "y", qty: 0, unit_price: Number.NaN, line_total: 0 }], newId);
    expect(rows[0].row.price).toBe("33.33");
    expect(rows[1].row).toMatchObject({ qty: "1", price: "0" });
  });

  it("hands over only the ticked rows that have a name", () => {
    const rows = reviewRows(READ.items, newId);
    rows[1] = { ...rows[1], row: { ...rows[1].row, name: "  " } };
    expect(tickedRows(rows).map((r) => r.name)).toEqual(["ข้าวผัดกุ้ง", "ส้มตำไทย", "ชาเย็น"]);
  });
});

describe("accepting a read fills the form", () => {
  const fresh = () => initialFormState("equal", "owner", "first");

  it("sets the title when empty, replaces the items and follows their total", () => {
    const patch = readToFormPatch({ title: READ.title, rawText: "", rows: tickedRows(reviewRows(READ.items, newId)) }, newId);
    const s = formReducer(fresh(), { type: "applyRead", ...patch });
    expect(s.title).toBe("ครัวคุณยาย สาขาสยาม");
    expect(s.items.map((r) => r.name)).toEqual(["ข้าวผัดกุ้ง", "ต้มยำกุ้ง", "ส้มตำไทย", "ชาเย็น"]);
    expect(resolveTotal(s.items, s.typedTotal)).toMatchObject({ total: 545, typed: false });
  });

  it("keeps a title the person already typed", () => {
    const typed = formReducer(fresh(), { type: "setTitle", title: "ข้าวทีมศุกร์" });
    const patch = readToFormPatch({ title: READ.title, rawText: "", rows: tickedRows(reviewRows(READ.items, newId)) }, newId);
    expect(formReducer(typed, { type: "applyRead", ...patch }).title).toBe("ข้าวทีมศุกร์");
  });

  it("drops a total typed before (the total is the ticked items', as on today's pages)", () => {
    const typed = formReducer(fresh(), { type: "typeTotal", value: 700 });
    const patch = readToFormPatch({ title: null, rawText: "", rows: tickedRows(reviewRows(READ.items, newId)) }, newId);
    expect(formReducer(typed, { type: "applyRead", ...patch }).typedTotal).toBeNull();
  });

  it("never writes the raw OCR text into the description", () => {
    const patch = readToFormPatch({ title: null, rawText: "ข้าวผัด  1  50.00", rows: [] }, newId);
    const typed = formReducer(fresh(), { type: "setDescription", description: "งานเลี้ยง" });
    expect(formReducer(typed, { type: "applyRead", ...patch }).description).toBe("งานเลี้ยง");
    expect(formReducer(fresh(), { type: "applyRead", ...patch }).description).toBe("");
  });

  it("with nothing ticked reads the raw text's lines instead", () => {
    const patch = readToFormPatch({ title: null, rawText: "ข้าวผัด  2  50.00\nTotal  1  100.00", rows: [] }, newId);
    expect(patch.items.map((r) => [r.name, r.qty, r.price])).toEqual([["ข้าวผัด", "2", "50"]]);
  });

  it("with nothing ticked and no lines leaves one empty row", () => {
    const patch = readToFormPatch({ title: null, rawText: "nothing here", rows: [] }, newId);
    expect(patch.items).toHaveLength(1);
    expect(patch.items[0]).toMatchObject({ name: "", qty: "1", price: "", assignedTo: [] });
  });
});

// The receipt of 27 December: 3,405.00 of food, 339.68 and 253.38 that are no clean 10% and 7%, rounded to 3,998.00.
describe("a read with the receipt's charges", () => {
  const CHARGED: OcrRead = {
    title: null,
    items: [{ name: "Dinner", qty: 1, unit_price: 3340, line_total: 3340 }, { name: "Dessert", qty: 1, unit_price: 65, line_total: 65 }],
    charges: [{ kind: "service_charge", name: "ค่าบริการ", value: "339.68", unit: "baht" }, { kind: "vat", name: "VAT", value: "253.38", unit: "baht" }],
    printedTotal: 3998,
    printedItemsTotal: null,
    rawText: "",
  };
  const accept = (rows = reviewRows(CHARGED.items, newId), start = initialFormState("equal", "owner", "first")) => {
    const source = totalSource(rows, CHARGED);
    const total = source === "receipt" ? CHARGED.printedTotal : null;
    const patch = readToFormPatch({ title: null, rawText: "", rows: tickedRows(rows), charges: CHARGED.charges, total }, newId);
    return { form: formReducer(start, { type: "applyRead", ...patch }), shown: reviewBill(rows, CHARGED, source) };
  };

  it("fills in the real total, and the sheet showed the same bill", () => {
    const { form, shown } = accept();
    expect(shown).toMatchObject({ total: 3998, missing: 0, lines: [{ amount: 339.68 }, { amount: 253.38 }, { name: "ปรับยอด", amount: -0.06 }] });
    expect(computeBill(form).total).toMatchObject({ itemsSum: 3405, total: 3998 });
  });

  it("a dish taken off takes its price off the bill", () => {
    const rows = reviewRows(CHARGED.items, newId);
    rows[1] = { ...rows[1], checked: false };
    const { form, shown } = accept(rows);
    expect(shown.total).toBe(3933.06);
    expect(computeBill(form).total.total).toBe(3933.06);
  });

  it("lists each charge with the printed percent, which never reaches the form", () => {
    const read: OcrRead = { ...CHARGED, charges: [{ ...CHARGED.charges[0], printedPercent: 10 }, { kind: "vat", name: "VAT", value: "7", unit: "percent" }, CHARGED.charges[1]] };
    expect(read.charges.map(chargeLabel)).toEqual(["ค่าบริการ 10%", "VAT 7%", "VAT"]);
    expect(withCharges(read, [true, false, false]).charges).toEqual([CHARGED.charges[0]]);
  });

  it("a charge taken off is off the bill, and an old preset does not come back", () => {
    const preset = formReducer(initialFormState("equal", "owner", "first"), { type: "addPreset", preset: "restaurant", ids: ["a", "b"] });
    const rows = reviewRows(CHARGED.items, newId);
    for (const [ticked, total] of [[[true, false], 3744.68], [[false, false], 3405]] as Array<[boolean[], number]>) {
      const read = withCharges(CHARGED, ticked);
      const source = totalSource(rows, read, true);
      const patch = readToFormPatch({ title: null, rawText: "", rows: tickedRows(rows), charges: read.charges, total: null, hadCharges: true }, newId);
      expect(source).toBe("items");
      expect(reviewBill(rows, read, source).total).toBe(total);
      expect(computeBill(formReducer(preset, { type: "applyRead", ...patch })).total.total).toBe(total);
    }
  });

  it("a dish the reader lost: says how much food is missing, and one tap makes the bill whole", () => {
    const lost: OcrRead = { ...CHARGED, items: CHARGED.items.slice(1), printedItemsTotal: 3405 };
    const rows = reviewRows(lost.items, newId);
    expect(reviewBill(rows, lost, "receipt")).toMatchObject({ itemsTotal: 65, total: 3998, missingFood: 3340 });
    const whole = withUnreadDish(rows, 3340, newId);
    expect(totalSource(whole, lost)).toBe("receipt");
    expect(reviewBill(whole, lost, "receipt")).toMatchObject({ count: 2, itemsTotal: 3405, total: 3998, missing: 0, missingFood: 0 });
  });

  it("a preset tapped before a receipt without charges stays, in the sheet as in the form", () => {
    const preset = formReducer(initialFormState("equal", "owner", "first"), { type: "addPreset", preset: "restaurant", ids: ["a", "b"] });
    const read: OcrRead = { ...CHARGED, charges: [], printedTotal: null };
    const rows = reviewRows(read.items, newId);
    const patch = readToFormPatch({ title: null, rawText: "", rows: tickedRows(rows), charges: [], total: null }, newId);
    // 3405 + 10% + 7% of that.
    expect(reviewBill(rows, read, "items", preset.lines).total).toBe(4007.69);
    expect(computeBill(formReducer(preset, { type: "applyRead", ...patch })).total.total).toBe(4007.69);
  });

  it("scanned twice, or after a preset was tapped, the charges are there once", () => {
    const preset = formReducer(initialFormState("equal", "owner", "first"), { type: "addPreset", preset: "restaurant", ids: ["a", "b"] });
    const twice = accept(undefined, accept(undefined, preset).form).form;
    expect(twice.lines.map((l) => l.value)).toEqual(["339.68", "253.38"]);
    expect(computeBill(twice).total.total).toBe(3998);
  });
});
