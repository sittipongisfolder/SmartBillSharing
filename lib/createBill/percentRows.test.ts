import { describe, expect, it } from "vitest";
import { formProblems, formReducer, initialFormState, statusPill, type FormAction, type FormState } from "./formState";
import { buildPublishBody } from "./payload";
import { percentView } from "./percentRows";
import type { Participant } from "./types";

const person = (id: string, name: string): Participant => ({ localId: id, kind: "user", userId: `u-${id}`, name });

function run(start: FormState, ...actions: FormAction[]): FormState {
  return actions.reduce(formReducer, start);
}

/** Four people, 599.50 baht, percent split, nobody has typed a share yet. */
const four = () =>
  run(
    initialFormState("percentage", "o", "i1"),
    { type: "setOwner", userId: "u-o", name: "พลอย" },
    { type: "setTitle", title: "เลี้ยงข้าว" },
    { type: "updateItem", id: "i1", patch: { name: "อาหาร", price: "599.50" } },
    { type: "addPerson", person: person("n", "นก") },
    { type: "addPerson", person: person("m", "มิ้นท์") },
    { type: "addPerson", person: person("b", "บีม") },
  );

const typePercent = (localId: string, text: string): FormAction => ({ type: "typePercent", localId, text });

/** Types a text the way a keyboard does: every partial value goes through the reducer. */
function typeKeys(state: FormState, kind: "typePercent" | "typeAmount", localId: string, text: string): FormState {
  let typed = "";
  let s = state;
  for (const ch of text) {
    typed += ch;
    s = formReducer(s, { type: kind, localId, text: typed });
  }
  return s;
}

const forty = () => {
  let s = four();
  s = typeKeys(s, "typePercent", "o", "40");
  s = typeKeys(s, "typePercent", "n", "30");
  s = typeKeys(s, "typePercent", "m", "20");
  s = typeKeys(s, "typePercent", "b", "10");
  return s;
};

describe("percent rows: the figures the screen shows", () => {
  it("shows 239.80, 179.85, 119.90, 59.95 for 40/30/20/10 of 599.50 (spec #15 reference)", () => {
    const view = percentView(forty());
    expect(view.rows.map((r) => r.amount)).toEqual([239.8, 179.85, 119.9, 59.95]);
    expect(view.rows.map((r) => r.amountField)).toEqual([239.8, 179.85, 119.9, 59.95]);
    expect(view.rows.map((r) => r.percentField)).toEqual([40, 30, 20, 10]);
    expect(view.gap).toBe(0);
    expect(view.shared).toBe(100);
  });

  it("starts as the equal split while nobody has typed", () => {
    const view = percentView(four());
    expect(view.rows.map((r) => r.amountField)).toEqual([149.88, 149.88, 149.87, 149.87]);
    expect(view.gap).toBe(0);
  });

  it("typing a percent key by key fills the baht field, and typing baht fills the percent field", () => {
    let s = typeKeys(four(), "typePercent", "o", "12.5");
    let row = percentView(s).rows[0];
    expect(row.percentField).toBe(12.5);
    expect(row.amountField).toBe(74.94); // 12.5 % of 599.50 = 74.9375
    s = typeKeys(s, "typeAmount", "o", "239.8");
    row = percentView(s).rows[0];
    expect(row.amountField).toBe(239.8);
    expect(row.percentField).toBe(40);
  });

  it("keeps the last typed field of a row: baht after a percent overrides it, and the reverse", () => {
    let s = typeKeys(four(), "typePercent", "o", "40");
    s = typeKeys(s, "typeAmount", "o", "100");
    expect(s.percent.o.mode).toBe("amount");
    expect(percentView(s).rows[0].percentField).toBe(16.68);
    s = typeKeys(s, "typePercent", "o", "25");
    expect(s.percent.o.mode).toBe("percent");
    expect(percentView(s).rows[0].amountField).toBe(149.88);
  });

  it("leaves the other rows empty once one row has a value, and the rows with no value are missing", () => {
    const s = typeKeys(four(), "typePercent", "o", "40");
    const view = percentView(s);
    expect(view.rows[1].percentField).toBe("");
    expect(view.rows[1].amountField).toBe("");
    expect(formProblems(s).map((p) => p.field)).toEqual(["percent"]);
  });

  it("keeps a percent above 100 to 100 and an emptied field empty", () => {
    let s = typeKeys(four(), "typePercent", "o", "150");
    expect(s.percent.o.percent).toBe(100);
    s = formReducer(s, typePercent("o", ""));
    expect(s.percent.o.percent).toBe("");
  });
});

describe("percent rows: the gap and the save refusals", () => {
  const gap = () => {
    let s = four();
    s = typeKeys(s, "typePercent", "o", "40");
    s = typeKeys(s, "typePercent", "n", "30");
    s = typeKeys(s, "typeAmount", "m", "100");
    s = typeKeys(s, "typeAmount", "b", "0");
    return s;
  };

  it("refuses a gap of 79.85 baht with the exact sentence, and the summary says how much is unshared", () => {
    const s = gap();
    const view = percentView(s);
    expect(view.gap).toBe(79.85);
    expect(view.shared).toBe(86.68);
    const refusals = formProblems(s).filter((p) => p.field === "shares" || p.field === "percent");
    expect(refusals.map((p) => p.message)).toEqual([
      'โหมด %: กรุณาใส่ "เปอร์เซ็นต์" หรือ "จำนวนเงิน" ให้ครบทุกคนที่เลือก',
    ]);
    // Once the last row holds a value the gap itself is what is refused.
    const filled = typeKeys(s, "typeAmount", "b", "0.01");
    expect(formProblems(filled).map((p) => p.message)).toContain(
      "ยอดของแต่ละคนรวมกันยังขาดอีก 79.84 บาท กรุณาแบ่งให้ครบก่อนบันทึก",
    );
  });

  it("offers the remainder on a row, and taking it closes the gap", () => {
    const s = gap();
    const beam = percentView(s).rows[3];
    expect(beam.fill).toEqual({ amount: 79.85, percent: 13.32 });
    const filled = formReducer(s, { type: "fillRemainder", localId: "b" });
    const view = percentView(filled);
    expect(view.rows[3].amountField).toBe(79.85);
    expect(view.gap).toBe(0);
    expect(formProblems(filled)).toEqual([]);
    expect(statusPill(filled)).toEqual({ tone: "ok", text: "แบ่งครบ 100%" });
  });

  it("adds the remainder to what a row already holds", () => {
    const s = gap();
    const filled = formReducer(s, { type: "fillRemainder", localId: "m" });
    expect(percentView(filled).rows[2].amountField).toBe(179.85);
    expect(percentView(filled).gap).toBe(0);
  });

  it("does not offer the remainder when the shares add up or are over", () => {
    expect(percentView(forty()).rows.every((r) => r.fill === null)).toBe(true);
    const over = typeKeys(forty(), "typePercent", "b", "20");
    expect(percentView(over).rows.every((r) => r.fill === null)).toBe(true);
    expect(formReducer(over, { type: "fillRemainder", localId: "b" })).toBe(over);
  });

  it("refuses an over-shared bill with the exact sentence and leaves the others' shares alone", () => {
    const over = typeKeys(forty(), "typePercent", "b", "20");
    const view = percentView(over);
    expect(view.gap).toBe(-59.95);
    expect(view.rows.map((r) => r.amount)).toEqual([239.8, 179.85, 119.9, 119.9]);
    expect(formProblems(over).map((p) => p.message)).toEqual(["ยอดของแต่ละคนรวมกันเกินยอดบิล 59.95 บาท กรุณาแก้ก่อนบันทึก"]);
  });

  it("says the gap or the excess in the bottom pill, and that the shares add up", () => {
    expect(statusPill(gap())).toEqual({ tone: "wait", text: "ยังไม่ได้แบ่ง 79.85 ฿" });
    expect(statusPill(typeKeys(forty(), "typePercent", "b", "20"))).toEqual({ tone: "bad", text: "แบ่งเกินยอดบิล 59.95 ฿" });
    expect(statusPill(forty())).toEqual({ tone: "ok", text: "แบ่งครบ 100%" });
  });
});

describe("percent split: the saved bill and the page", () => {
  it("saves the stored fields the old percent page saved: splitType, each amount and percent", () => {
    const body = buildPublishBody({ ...forty() });
    expect(body.splitType).toBe("percentage");
    expect(body.totalPrice).toBe(599.5);
    expect(body.participants.map((p) => [p.amount, p.percent])).toEqual([
      [239.8, 40],
      [179.85, 30],
      [119.9, 20],
      [59.95, 10],
    ]);
    expect(body.participant).toEqual(body.participants);
  });

  it("no longer holds back a percent bill that can be saved", () => {
    expect(formProblems(forty())).toEqual([]);
    expect(formProblems(forty()).some((p) => p.field === "split")).toBe(false);
  });

  it("does not hold back by-item either: the percent rows are simply not part of it", () => {
    const s = formReducer(forty(), { type: "setSplitType", splitType: "personal" });
    expect(formProblems(s).map((p) => p.field)).toEqual([]);
  });

  it("keeps the typed percents when the type is switched away and back", () => {
    const s = run(forty(), { type: "setSplitType", splitType: "equal" }, { type: "setSplitType", splitType: "percentage" });
    expect(percentView(s).rows.map((r) => r.amount)).toEqual([239.8, 179.85, 119.9, 59.95]);
  });

  it("gives the removed person's share back to the shares to fill", () => {
    const s = run(forty(), { type: "removePerson", localId: "b" });
    const view = percentView(s);
    expect(view.rows).toHaveLength(3);
    expect(view.gap).toBe(59.95);
  });

  it("follows a typed total: percent rows move with it, baht rows keep their amount", () => {
    let s = typeKeys(four(), "typePercent", "o", "50");
    s = typeKeys(s, "typeAmount", "n", "100");
    s = formReducer(s, { type: "typeTotal", value: 400 });
    const rows = percentView(s).rows;
    expect(rows[0].amountField).toBe(200);
    expect(rows[1].amountField).toBe(100);
  });
});

describe("the pill writes amounts as the summary does", () => {
  it("groups thousands in the pill of a bill of 12,000 and more", () => {
    const big = run(four(), { type: "updateItem", id: "i1", patch: { price: "12000" } });
    const part = typeKeys(big, "typePercent", "o", "10");
    expect(statusPill(part).text).toBe("ยังไม่ได้แบ่ง 10,800.00 ฿");
    const over = typeKeys(big, "typePercent", "o", "100");
    const more = typeKeys(over, "typePercent", "n", "20");
    expect(statusPill(more).text).toBe("แบ่งเกินยอดบิล 2,400.00 ฿");
  });
});

describe("percent rows: which field shows a derived value", () => {
  it("marks both fields of every row derived while nobody has typed", () => {
    const view = percentView(four());
    expect(view.rows.map((r) => r.percentDerived)).toEqual([true, true, true, true]);
    expect(view.rows.map((r) => r.amountDerived)).toEqual([true, true, true, true]);
  });

  it("marks only the other field derived once a row has a typed value", () => {
    const s = typeKeys(four(), "typePercent", "o", "40");
    const owner = percentView(s).rows[0];
    expect(owner.percentDerived).toBe(false);
    expect(owner.amountDerived).toBe(true);
    const s2 = typeKeys(four(), "typeAmount", "o", "100");
    const owner2 = percentView(s2).rows[0];
    expect(owner2.amountDerived).toBe(false);
    expect(owner2.percentDerived).toBe(true);
  });

  it("marks an empty field (a person left without a value) not derived: nothing to replace", () => {
    const s = typeKeys(four(), "typePercent", "o", "40");
    const nik = percentView(s).rows[1];
    expect(nik.percentField).toBe("");
    expect(nik.percentDerived).toBe(false);
    expect(nik.amountDerived).toBe(false);
  });

  it("goes back to derived when the typed value is cleared", () => {
    let s = typeKeys(four(), "typePercent", "o", "40");
    s = formReducer(s, typePercent("o", ""));
    expect(percentView(s).rows[0].percentDerived).toBe(true);
  });
});
