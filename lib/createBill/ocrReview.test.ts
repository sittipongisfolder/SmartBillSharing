import { describe, expect, it } from "vitest";
import type { OcrItem } from "@/lib/ocrItems";
import { readToFormPatch } from "./ocrAccept";
import { formReducer, initialFormState } from "./formState";
import { reviewRows, reviewTotals, tickedRows, type OcrRead } from "./ocrReview";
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
const READ: OcrRead = { title: "ครัวคุณยาย สาขาสยาม", items: ITEMS, total: 599.5, rawText: "" };

let n = 0;
const newId = () => `id${++n}`;

describe("the review sheet's rows", () => {
  it("ticks every item except a service charge, VAT or total line", () => {
    const rows = reviewRows(READ.items, newId);
    expect(rows.map((r) => r.checked)).toEqual([true, true, true, true, false]);
    expect(rows[0].row).toMatchObject({ name: "ข้าวผัดกุ้ง", qty: "2", price: "80" });
  });

  it("totals what was read, all rows, and the ticked rows (545.00 against 599.50)", () => {
    const rows = reviewRows(READ.items, newId);
    expect(reviewTotals(rows, READ.total)).toEqual({ fromOcr: 599.5, all: 599.5, selected: 545, count: 4 });
  });

  it("falls back to the rows' sum when the receipt printed no total", () => {
    const rows = reviewRows(READ.items, newId);
    expect(reviewTotals(rows, null).fromOcr).toBe(599.5);
  });

  it("follows an edited quantity and unit price", () => {
    const rows = reviewRows(READ.items, newId);
    rows[0] = { ...rows[0], row: { ...rows[0].row, qty: "3", price: "85.50" } };
    expect(reviewTotals(rows, READ.total).selected).toBe(256.5 + 220 + 60 + 105);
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
