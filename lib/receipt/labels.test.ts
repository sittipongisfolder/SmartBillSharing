import { describe, expect, it } from "vitest";
import { isBadItemName, isReceiptLabel } from "./labels";

describe("a dish whose name holds a receipt word stays a dish", () => {
  it.each([
    "Vegetable Fried Rice", "Stir-fried Vegetables", "Sometimes Latte", "Private Label Water", "Set Date Night", "Fries (Large Order)",
    "Cashew Chicken", "Bangkok Beer", "Table Water", "Date Cake", "Orange Juice", "Changeover Ale", "Cardamom Bun", "Time Out Burger", "Take Away Box",
    "ต้มยำรวม", "รวมมิตรทะเล", "ข้าวผัดรวมมิตร", "หมูทอนซิลย่าง", "รวมมิตร", "ผัดผักรวม",
  ])("%s", (name) => expect(isBadItemName(name)).toBe(false));
});

describe("a receipt's own line is no dish", () => {
  it.each([
    "Service Charge", "Service charge 10%", "VAT 7%", "Exclude VAT 7%", "Total Vat Included", "Grand Total", "Sub Total", "Subtotal", "Amount Net",
    "TABLE B12 (11)", "Table: 5", "Order No. 1234", "Order #12", "Date 21/04/66", "Time 19:30", "Cash", "Change", "Discount 10%", "Rounding", "ITEMS :24", "Items", "Credit Card",
    "Queue 12", "PromptPay", "Take away", "Dine in", "Thank you", "ABC Co., Ltd", "ABC CO.,LTD",
    "ยอดรวม", "รวม", "รวมทั้งสิ้น", "ภาษีมูลค่าเพิ่ม 7%", "ค่าบริการ 10%", "รับเงินสด", "ราคาก่อนภาษี", "Member Discount 10%", "Delivery Charge", "เงินสด", "เงินทอน", "ทอน", "วันที่ 21/04/66", "ส่วนลด",
  ])("%s", (name) => expect(isReceiptLabel(name)).toBe(true));
});

it("a long line of numbers costs no time", () => {
  const started = performance.now();
  isReceiptLabel(`Order ${"1".repeat(5_000)} A?ก`);
  isReceiptLabel(`Table ${"1 ".repeat(5_000)}?`);
  expect(performance.now() - started).toBeLessThan(200);
});
