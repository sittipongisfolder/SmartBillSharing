import { describe, expect, it } from "vitest";
import { showsPhoneTabBar } from "@/lib/client/phoneNav";
import { normalizeMoneyText } from "@/lib/money";
import { formProblems, formReducer, initialFormState, isDirty, statusPill, type FormAction, type FormState } from "./formState";
import { buildPublishBody, resolveTotal, validateBill } from "./index";
import type { Participant } from "./types";

const person = (id: string, name: string): Participant => ({ localId: id, kind: "user", userId: `u-${id}`, name });

function run(start: FormState, ...actions: FormAction[]): FormState {
  return actions.reduce(formReducer, start);
}

const fresh = () => run(initialFormState("equal", "owner", "i1"), { type: "setOwner", userId: "u-owner", name: "พลอย" });

describe("switching the split type", () => {
  it("keeps the title, people, items and the typed total", () => {
    const typed = run(
      fresh(),
      { type: "setTitle", title: "เลี้ยงข้าว" },
      { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", price: "545" } },
      { type: "addPerson", person: person("nok", "นก") },
      { type: "typeTotal", value: 599.5 },
    );
    for (const to of ["percentage", "personal", "equal"] as const) {
      const switched = formReducer(typed, { type: "setSplitType", splitType: to });
      expect(switched.splitType).toBe(to);
      expect(switched.title).toBe("เลี้ยงข้าว");
      expect(switched.items).toEqual(typed.items);
      expect(switched.participants).toEqual(typed.participants);
      expect(switched.typedTotal).toBe(599.5);
    }
  });
});

describe("the total", () => {
  const withItems = () =>
    run(
      fresh(),
      { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", qty: "2", price: "80" } },
      { type: "addItem", id: "i2" },
      { type: "updateItem", id: "i2", patch: { name: "ต้มยำ", price: "385" } },
    );

  it("follows the items, then keeps a different typed total through item edits", () => {
    const s = withItems();
    expect(resolveTotal(s.items, s.typedTotal).total).toBe(545);
    const typed = formReducer(s, { type: "typeTotal", value: 599.5 });
    const edited = formReducer(typed, { type: "updateItem", id: "i1", patch: { price: "90" } });
    const r = resolveTotal(edited.items, edited.typedTotal);
    expect(r.total).toBe(599.5);
    expect(r.typed).toBe(true);
    expect(r.difference).toBe(34.5); // items now 2 x 90 + 385 = 565.00, a 34.50 service charge
  });

  it("goes back to the items sum on 'use the items total'", () => {
    const typed = formReducer(withItems(), { type: "typeTotal", value: 599.5 });
    const back = formReducer(typed, { type: "useItemsTotal" });
    expect(resolveTotal(back.items, back.typedTotal)).toMatchObject({ total: 545, typed: false });
  });
});

describe("the form's people and items", () => {
  it("never removes the owner row, and adds a friend once", () => {
    const s = run(fresh(), { type: "addPerson", person: person("nok", "นก") }, { type: "addPerson", person: person("nok", "นก") });
    expect(s.participants.map((p) => p.name)).toEqual(["พลอย", "นก"]);
    expect(formReducer(s, { type: "removePerson", localId: "owner" }).participants).toHaveLength(2);
    expect(formReducer(s, { type: "removePerson", localId: "nok" }).participants).toHaveLength(1);
  });

  it("keeps one item card when the last one is removed", () => {
    const s = run(fresh(), { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", price: "80" } }, { type: "removeItem", id: "i1" });
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({ name: "", price: "", qty: "1" });
  });
});

describe("unsaved changes", () => {
  it("is clean with only the owner row, dirty after typing, from the same state", () => {
    expect(isDirty(fresh())).toBe(false);
    expect(isDirty(formReducer(fresh(), { type: "setTitle", title: "x" }))).toBe(true);
    expect(isDirty(formReducer(fresh(), { type: "updateItem", id: "i1", patch: { price: "5" } }))).toBe(true);
    expect(isDirty(formReducer(fresh(), { type: "addPerson", person: person("nok", "นก") }))).toBe(true);
  });
});

describe("saving with problems", () => {
  it("lists every problem at once with the field each belongs to", () => {
    const problems = validateBill({ ...fresh() });
    expect(problems.map((p) => p.field)).toEqual(["title", "items", "participants", "total"]);
  });
});

describe("the order of problems", () => {
  it("follows the screen: title, people, items, total", () => {
    expect(formProblems(fresh()).map((p) => p.field)).toEqual(["title", "participants", "items", "total"]);
  });

  it("gives percent and shares problems way to the one refusal the page can show (by item, until #54)", () => {
    const state = formReducer(fresh(), { type: "setSplitType", splitType: "personal" });
    expect(formProblems(state).map((p) => p.field)).toEqual(["title", "participants", "items", "total", "split"]);
    const typed = run(
      state,
      { type: "setTitle", title: "x" },
      { type: "addPerson", person: person("nok", "นก") },
      { type: "updateItem", id: "i1", patch: { name: "a", price: "100" } },
    );
    expect(formProblems(typed).map((p) => p.field)).toEqual(["split"]);
  });
});

describe("the bill that is saved", () => {
  it("splits 599.50 four ways as 149.88, 149.88, 149.87, 149.87 with today's body shape", () => {
    const s = run(
      fresh(),
      { type: "setTitle", title: "เลี้ยงข้าว" },
      { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", price: "599.50" } },
      { type: "addPerson", person: person("a", "นก") },
      { type: "addPerson", person: person("b", "มิ้นท์") },
      { type: "addPerson", person: person("c", "บีม") },
    );
    expect(validateBill({ ...s })).toEqual([]);
    const body = buildPublishBody({ ...s });
    expect(body.totalPrice).toBe(599.5);
    expect(body.splitType).toBe("equal");
    expect(body.participants.map((p) => p.amount)).toEqual([149.88, 149.88, 149.87, 149.87]);
    expect(body.participant).toEqual(body.participants);
    expect(body.items).toEqual([{ items: "ข้าวผัด", qty: 1, unit_price: 599.5, price: 599.5, line_total: 599.5 }]);
  });
});

describe("the status pill", () => {
  it("says what is missing, then that the shares add up", () => {
    expect(statusPill(fresh())).toEqual({ tone: "wait", text: "ใส่รายการและราคาก่อน" });
    const priced = formReducer(fresh(), { type: "updateItem", id: "i1", patch: { name: "x", price: "10" } });
    expect(statusPill(priced)).toEqual({ tone: "wait", text: "เพิ่มเพื่อนก่อน" });
    const two = formReducer(priced, { type: "addPerson", person: person("nok", "นก") });
    expect(statusPill(two)).toEqual({ tone: "ok", text: "หารครบ 2 คน" });
  });
});

describe("typing a money field as a person does", () => {
  it("keeps the partial values a keyboard goes through", () => {
    let text = "";
    const seen: string[] = [];
    for (const ch of "1234.5") {
      text = normalizeMoneyText(text + ch);
      seen.push(text);
    }
    expect(seen).toEqual(["1", "12", "123", "1234", "1234.", "1234.5"]);
  });
});

describe("the phone tab bar", () => {
  it("is hidden on the new create-bill route and shown on every other page", () => {
    expect(showsPhoneTabBar("/open-bill/new")).toBe(false);
    for (const p of ["/open-bill", "/dashboard", "/history", "/friends", "/settings", "/open-bill/create-equal"]) {
      expect(showsPhoneTabBar(p)).toBe(true);
    }
  });
});

describe("the leave guard and the receipt photo (#52)", () => {
  it("counts a picked photo as typing", () => {
    expect(isDirty(fresh())).toBe(false);
    expect(isDirty(fresh(), { hasReceipt: true })).toBe(true);
  });
});
