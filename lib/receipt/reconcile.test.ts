import { describe, expect, it } from "vitest";
import { proveRead, type VoidRow } from "./reconcile";

const item = (name: string, qty: number, line: number) => ({ name, qty, unit_price: line / qty, line_total: line });
const FOOD = [item("Rice", 2, 200), item("Soup", 1, 100), item("Tea", 3, 100)]; // 400
const prove = (summary: string, voids: VoidRow[] = [], items = FOOD, total: number | null = null) => proveRead(items, voids, summary, total);
const lines = (summary: string, voids?: VoidRow[]) => prove(summary, voids)?.charges.map((c) => `${c.kind} ${c.name} ${c.value}${c.unit === "percent" ? "%" : ""}`);

describe("charges that add up to the printed total", () => {
  it.each([
    ["nothing but a total", "Total 400.00", []],
    ["a clean 10% and 7% stay percents", "Sub Total 400.00\nService Charge 10% 40.00\nVAT 7% 30.80\nGrand Total 470.80", ["service_charge ค่าบริการ 10%", "vat VAT 7%"]],
    ["a service charge over part of the food is in baht, the VAT still a percent", "Service Charge 10% 30.00\nVAT 7% 30.10\nTotal 460.10", ["service_charge ค่าบริการ 30", "vat VAT 7%"]],
    ["no percent printed", "ค่าบริการ 40.00\nภาษีมูลค่าเพิ่ม 30.80\nยอดสุทธิ 470.80", ["service_charge ค่าบริการ 40", "vat VAT 30.8"]],
    ["a VAT already in the prices is left out", "Total 400.00\nVATable 373.83\nVAT 7% 26.17", []],
    ["a VAT already in the prices beside a service charge", "Service charge 10% 40.00\nTotal 440.00\nVAT included 7% 28.79", ["service_charge ค่าบริการ 10%"]],
    ["a discount, with or without its minus sign", "Discount 10% -40.00\nNet 360.00", ["food_discount ส่วนลด 10%"]],
    ["two discounts keep two names", "ส่วนลด 40.00\nคูปอง 20.00\nรวมทั้งสิ้น 340.00", ["food_discount ส่วนลด 40", "food_discount คูปอง 20"]],
    ["a delivery fee and a tip", "ค่าส่ง 25.00\nทิป 10.00\nรวมทั้งสิ้น 435.00", ["fee ค่าส่ง 25", "fee ทิป 10"]],
    ["the last total printed is what was paid", "Total 400.00\nService charge 10% 40.00\nNet 440.00", ["service_charge ค่าบริการ 10%"]],
    ["a card slip's own total", "Total 400.00\nVISA 400.00\nSignature 400.00", []],
    ["cash and change are neither", "Total 400.00\nCash 1000.00\nChange 600.00", []],
    ["a subtotal above a discounted total", "Sub Total 400.00\nDiscount -40.00\nTotal 360.00\nVisa 360.00", ["food_discount ส่วนลด 40"]],
    ["a total after rounding", "VAT 7% 28.75\nTotal 428.75\nTotal after rounding 428.00", ["vat VAT 28.75"]],
    ["labels first, amounts after", "Sub Total\nService charge 10%\nTotal\n400.00\n40.00\n440.00", ["service_charge ค่าบริการ 10%"]],
    ["labels beside the next line's amount", "ITEMS :6\nService charge 10% 400.00\nVAT 7% 40.00\nBefore Rounding 30.80\nRounding 470.80\nTotal 0.20\nSignature 471.00", ["service_charge ค่าบริการ 10%", "vat VAT 7%"]],
  ])("%s", (_what, summary, expected) => expect(lines(summary)).toEqual(expected));

  it("keeps the printed total when the shop rounded it", () => {
    expect(prove("Service charge 10% 40.00\nVAT 7% 30.80\nRounding -0.80\nTotal 470.00")).toMatchObject({ total: 470 });
  });

  it("uses the text model's total when the text has none", () => expect(prove("", [], FOOD, 400)?.total).toBe(400));
});

describe("a cancelled row", () => {
  it("takes its number off the dish it names", () => {
    expect(prove("Total 300.00", [{ name: "RICE", amount: 100 }])?.items[0]).toMatchObject({ name: "Rice", qty: 1, line_total: 100 });
  });
  it("takes the dish away when all of it was cancelled", () => {
    expect(prove("Total 300.00", [{ name: "Soup", amount: 100 }])?.items.map((i) => i.name)).toEqual(["Rice", "Tea"]);
  });
  it("is a discount when no dish has its name", () => expect(lines("Total 350.00", [{ name: "Set promotion", amount: 50 }])).toEqual(["food_discount ส่วนลด 50"]));
});

describe("what does not add up is never proven", () => {
  it.each([
    ["a baht off", "Total 401.00"],
    ["no total", "Service charge 10% 40.00"],
    ["a service charge that is not in the total", "Service charge 10% 40.00\nTotal 400.00"],
    ["a dish that is missing", "Service charge 10% 45.00\nTotal 495.00"],
    ["a total of zero", "Total 0.00"],
    ["points taken off under the total", "Total 400.00\nPoints redeemed -40.00\nPromptPay 360.00"],
    ["a member's price", "Total 400.00\nสมาชิก -40.00"],
    ["ลด by itself", "Total 400.00\nลด 40.00"],
    ["a charge known by half its name, then cash", "Total 400.00\nบริการ 40.00\nเงินสด 440.00"],
    ["a corkage under the total, cash and change", "Total 400.00\nCorkage 40.00\nCash 500.00\nChange 60.00"],
    ["cash that says another total", "รวมเงิน 400.00\nปัดเศษ -0.20\nเงินสด 900.00\nเงินทอน 500.20"],
    ["a VAT on top, then what was paid", "Total 400.00\nVAT 7% 28.00\nPromptPay 428.00"],
    ["the same under a word not known here", "Total 400.00\nVAT 7% 26.00\nยอดโอน 426.00"],
    ["a VAT too large to be in the total", "Total 400.00\nVAT 7% 28.00"],
    ["a net before VAT printed last", "Grand Total 428.00\nNet 400.00\nVAT 7% 28.00"],
    ["a charge under a word not known here", "Total 400.00\nSrv 10% 40.00\nPay 440.00"],
    ["a percent under a word not known here", "Srv 10% 40.00\nTotal 400.00"],
    ["amounts without a label of their own", "Total\n400.00\n40.00\n440.00"],
    ["more amounts than labels", "Service charge 10%\nTotal\n400.00\n40.00\n440.00"],
  ])("%s", (_what, summary) => expect(prove(summary)).toBeNull());
  it("no items", () => expect(prove("Total 400.00", [], [])).toBeNull());
});

it("a VAT inside a small total is not added to it", () => {
  expect(prove("Total 15.00\nVAT 7% 0.98", [], [item("Water", 1, 15)])).toMatchObject({ charges: [], total: 15 });
});
