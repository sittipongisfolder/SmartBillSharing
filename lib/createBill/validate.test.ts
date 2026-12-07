import { describe, expect, it } from "vitest";
import { validateBill } from "./validate";
import { bill, item, mint, nok, ploy } from "./testData";

const messages = (input: Parameters<typeof validateBill>[0]) => validateBill(input).map((p) => p.message);

describe("validateBill: today's sentences, every problem at once", () => {
  it("a good bill has no problem", () => {
    expect(validateBill(bill({}))).toEqual([]);
  });

  it("lists title, items, people and total together, each with its field", () => {
    const result = validateBill(
      bill({ title: "  ", items: [item("i1", "", "1", "50")], participants: [ploy] }),
    );
    expect(result).toEqual([
      { field: "title", message: "กรุณากรอกชื่อบิล" },
      { field: "items", message: "กรุณาเพิ่มรายการอาหารอย่างน้อย 1 รายการ" },
      { field: "participants", message: "ต้องมีผู้เข้าร่วมอย่างน้อย 2 คน ระบบนี้ใช้สำหรับหารบิล" },
      { field: "total", message: "ยอดรวมต้องมากกว่า 0 บาท" },
    ]);
  });

  it("nobody chosen has its own sentence", () => {
    expect(messages(bill({ participants: [] }))).toEqual(["กรุณาเลือก Participants อย่างน้อย 1 คน"]);
  });

  it("a total of zero is refused", () => {
    expect(messages(bill({ items: [item("i1", "x", "1", "0")] }))).toEqual(["ยอดรวมต้องมากกว่า 0 บาท"]);
  });

  it("by item asks for an item too, like the other two", () => {
    expect(messages(bill({ splitType: "personal", items: [] }))).toContain(
      "กรุณาเพิ่มรายการอาหารอย่างน้อย 1 รายการ",
    );
  });

  it("by item with an unassigned item is not a problem (it goes to the owner)", () => {
    const input = bill({ splitType: "personal", items: [item("i1", "x", "1", "50", [])] });
    expect(validateBill(input)).toEqual([]);
  });
});

describe("validateBill: percent rows", () => {
  const base = { splitType: "percentage" as const, participants: [ploy, nok], typedTotal: 100 };

  it("a row left empty while another is typed", () => {
    const result = validateBill(bill({ ...base, percent: { "l-ploy": { mode: "percent", percent: 50, amount: "" } } }));
    expect(result).toEqual([
      { field: "percent", message: 'โหมด %: กรุณาใส่ "เปอร์เซ็นต์" หรือ "จำนวนเงิน" ให้ครบทุกคนที่เลือก' },
    ]);
  });

  it("short by more than the rounding allowance names the amount", () => {
    const result = validateBill(
      bill({
        ...base,
        percent: {
          "l-ploy": { mode: "percent", percent: 50, amount: "" },
          "l-nok": { mode: "percent", percent: 30, amount: "" },
        },
      }),
    );
    expect(result).toEqual([
      { field: "shares", message: "ยอดของแต่ละคนรวมกันยังขาดอีก 20.00 บาท กรุณาแบ่งให้ครบก่อนบันทึก" },
    ]);
  });

  it("over the total names the amount", () => {
    const result = validateBill(
      bill({
        ...base,
        percent: {
          "l-ploy": { mode: "percent", percent: 60, amount: "" },
          "l-nok": { mode: "percent", percent: 50, amount: "" },
        },
      }),
    );
    expect(result).toEqual([
      { field: "shares", message: "ยอดของแต่ละคนรวมกันเกินยอดบิล 10.00 บาท กรุณาแก้ก่อนบันทึก" },
    ]);
  });

  it("an amount of 1,234.50 is written without a thousands comma, as today", () => {
    const result = validateBill(
      bill({
        ...base,
        typedTotal: 2000,
        percent: {
          "l-ploy": { mode: "amount", percent: "", amount: 500 },
          "l-nok": { mode: "amount", percent: "", amount: 265.5 },
        },
      }),
    );
    expect(result[0].message).toBe("ยอดของแต่ละคนรวมกันยังขาดอีก 1234.50 บาท กรุณาแบ่งให้ครบก่อนบันทึก");
  });

  it("the allowance of one satang per percent row is valid, one more is refused", () => {
    const three = {
      splitType: "percentage" as const,
      participants: [ploy, nok, mint],
      typedTotal: 100,
    };
    const ok = validateBill(
      bill({
        ...three,
        percent: {
          "l-ploy": { mode: "percent", percent: 33.31, amount: "" },
          "l-nok": { mode: "percent", percent: 33.33, amount: "" },
          "l-mint": { mode: "percent", percent: 33.33, amount: "" },
        },
      }),
    );
    expect(ok).toEqual([]);
    const refused = validateBill(
      bill({
        ...three,
        percent: {
          "l-ploy": { mode: "percent", percent: 33.3, amount: "" },
          "l-nok": { mode: "percent", percent: 33.33, amount: "" },
          "l-mint": { mode: "percent", percent: 33.33, amount: "" },
        },
      }),
    );
    expect(refused).toEqual([
      { field: "shares", message: "ยอดของแต่ละคนรวมกันยังขาดอีก 0.04 บาท กรุณาแบ่งให้ครบก่อนบันทึก" },
    ]);
  });

  it("nobody typed a percent: the equal split, no problem", () => {
    expect(validateBill(bill({ ...base }))).toEqual([]);
  });

  it("share problems wait until there is a total and two people", () => {
    expect(messages(bill({ ...base, participants: [ploy], percent: { "l-ploy": { mode: "percent", percent: 10, amount: "" } } }))).toEqual([
      "ต้องมีผู้เข้าร่วมอย่างน้อย 2 คน ระบบนี้ใช้สำหรับหารบิล",
    ]);
  });
});
