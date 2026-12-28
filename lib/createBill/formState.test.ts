import { describe, expect, it } from "vitest";
import { showsPhoneTabBar } from "@/lib/client/phoneNav";
import { normalizeMoneyText } from "@/lib/money";
import { formProblems, formReducer, initialFormState, isDirty, statusPill, type FormAction, type FormState } from "./formState";
import { buildPublishBody, computeBill, resolveTotal, validateBill } from "./index";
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

  it("has no refusal of its own for by item any more, only the usual problems", () => {
    const state = formReducer(fresh(), { type: "setSplitType", splitType: "personal" });
    expect(formProblems(state).map((p) => p.field)).toEqual(["title", "participants", "items", "total"]);
    const typed = run(
      state,
      { type: "setTitle", title: "x" },
      { type: "addPerson", person: person("nok", "นก") },
      { type: "updateItem", id: "i1", patch: { name: "a", price: "100" } },
    );
    expect(formProblems(typed)).toEqual([]);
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
    for (const p of ["/open-bill", "/dashboard", "/history", "/friends", "/settings"]) {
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

// By item (#54): the four people and items of spec #15's reference case.
const byItem = () =>
  run(
    initialFormState("personal", "owner", "i1"),
    { type: "setOwner", userId: "u-owner", name: "พลอย" },
    { type: "setTitle", title: "ข้าวเที่ยง" },
    { type: "addPerson", person: person("nok", "นก") },
    { type: "addPerson", person: { localId: "mint", kind: "guest", guestId: "g-mint", name: "มิ้นท์" } },
    { type: "addPerson", person: { localId: "beam", kind: "guest", guestId: "g-beam", name: "บีม" } },
    { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", qty: "2", price: "80" } },
    { type: "addItem", id: "i2" },
    { type: "updateItem", id: "i2", patch: { name: "ต้มยำ", qty: "4", price: "55" } },
    { type: "addItem", id: "i3" },
    { type: "updateItem", id: "i3", patch: { name: "ส้มตำ", price: "105" } },
    { type: "addItem", id: "i4" },
    { type: "updateItem", id: "i4", patch: { name: "ปลาทอด", price: "60" } },
    { type: "toggleAssign", itemId: "i1", localId: "nok" },
    { type: "assignAll", itemId: "i2" },
    { type: "toggleAssign", itemId: "i3", localId: "owner" },
    { type: "toggleAssign", itemId: "i3", localId: "beam" },
    { type: "typeTotal", value: 599.5 },
  );
const assigned = (s: FormState, id: string) => s.items.find((r) => r.id === id)?.assignedTo;
const amountsOf = (s: FormState) => computeBill(s).rows.map((r) => r.amount);

describe("assigning people to an item (by item)", () => {
  it("one tap is theirs, a second tap shares it, a tap on a chip again takes it off", () => {
    let s = byItem();
    s = run(s, { type: "toggleAssign", itemId: "i4", localId: "mint" });
    expect(assigned(s, "i4")).toEqual(["mint"]);
    s = run(s, { type: "toggleAssign", itemId: "i4", localId: "nok" });
    expect(assigned(s, "i4")).toEqual(["mint", "nok"]);
    s = run(s, { type: "toggleAssign", itemId: "i4", localId: "mint" });
    expect(assigned(s, "i4")).toEqual(["nok"]);
  });

  it("ทุกคน picks everyone on the bill and ล้าง leaves nobody", () => {
    let s = run(byItem(), { type: "assignAll", itemId: "i4" });
    expect(assigned(s, "i4")).toEqual(["owner", "nok", "mint", "beam"]);
    s = run(s, { type: "clearAssign", itemId: "i4" });
    expect(assigned(s, "i4")).toEqual([]);
  });

  it("gives the reference shares 118.25 / 236.50 / 126.50 / 118.25, and with the 60.00 dish for the owner's seat unassigned 184.25 / 236.50 / 60.50 / 118.25", () => {
    const s = run(byItem(), { type: "toggleAssign", itemId: "i4", localId: "mint" });
    expect(amountsOf(s)).toEqual([118.25, 236.5, 126.5, 118.25]);
    expect(amountsOf(byItem())).toEqual([184.25, 236.5, 60.5, 118.25]);
  });

  it("keeps the assignments when the type is switched away and back", () => {
    const s = run(byItem(), { type: "setSplitType", splitType: "equal" }, { type: "setSplitType", splitType: "personal" });
    expect(assigned(s, "i1")).toEqual(["nok"]);
    expect(amountsOf(s)).toEqual([184.25, 236.5, 60.5, 118.25]);
  });
});

describe("a person removed after being assigned", () => {
  it("drops their chips from every item and the shares still add up to the total", () => {
    const s = run(byItem(), { type: "removePerson", localId: "nok" });
    expect(s.items.every((r) => !r.assignedTo.includes("nok"))).toBe(true);
    expect(assigned(s, "i1")).toEqual([]);
    expect(assigned(s, "i2")).toEqual(["owner", "mint", "beam"]);
    const cents = amountsOf(s).reduce((sum, a) => sum + Math.round(a * 100), 0);
    expect(cents).toBe(59950);
  });

  it("does not bring the chips back when the same friend is added again", () => {
    const s = run(byItem(), { type: "removePerson", localId: "nok" }, { type: "addPerson", person: person("nok2", "นก") });
    expect(s.items.every((r) => !r.assignedTo.includes("nok2") && !r.assignedTo.includes("nok"))).toBe(true);
  });

  it("drops a friend's chips when that friend becomes the owner and leaves the list", () => {
    const s = run(byItem(), { type: "setOwner", userId: "u-nok", name: "นก" });
    expect(s.participants.some((p) => p.localId === "nok")).toBe(false);
    expect(s.items.every((r) => !r.assignedTo.includes("nok"))).toBe(true);
  });

  it("keeps everything when the owner row is refused removal", () => {
    expect(run(byItem(), { type: "removePerson", localId: "owner" })).toEqual(byItem());
  });
});

describe("an accepted read of the receipt replaces the rows, assignments included", () => {
  it("leaves no chip on a row that is gone, and the new rows are the owner's", () => {
    const read = [
      { id: "r1", name: "ชาเย็น", qty: "1", price: "40", assignedTo: [] as string[] },
      { id: "r2", name: "ข้าวมันไก่", qty: "2", price: "50", assignedTo: ["ghost", "nok"] },
    ];
    const s = run(byItem(), { type: "applyRead", title: null, items: read });
    expect(s.items.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(assigned(s, "r1")).toEqual([]);
    expect(assigned(s, "r2")).toEqual(["nok"]);
    expect(computeBill(s).unassigned).toEqual({ count: 1, amount: 40 });
    expect(amountsOf(s)).toEqual([40, 100, 0, 0]);
  });

  it("does not let a chip tapped on a row that is gone change anything", () => {
    const s = run(byItem(), { type: "applyRead", title: null, items: [{ id: "r1", name: "ชา", qty: "1", price: "40", assignedTo: [] }] });
    expect(run(s, { type: "toggleAssign", itemId: "i2", localId: "nok" })).toEqual(s);
  });
});

describe("the status pill by item", () => {
  it("counts the items nobody was picked for, then says every item has someone", () => {
    expect(statusPill(byItem())).toEqual({ tone: "wait", text: "1 รายการยังไม่ได้เลือกคน" });
    const done = run(byItem(), { type: "toggleAssign", itemId: "i4", localId: "mint" });
    expect(statusPill(done)).toEqual({ tone: "ok", text: "ทุกรายการมีเจ้าของ" });
  });

  it("does not stop the save: an unassigned item counts as the owner's", () => {
    expect(formProblems(byItem())).toEqual([]);
  });
});

describe("a bill put on a trip", () => {
  it("keeps the owner and the people of the trip, and takes everybody else off the bill and its items", () => {
    const person = (localId: string, userId: string) => ({ localId, kind: "user" as const, userId, name: localId });
    let state = formReducer(initialFormState("personal", "me", "item"), { type: "setOwner", userId: "u0", name: "Me" });
    for (const p of [person("stays", "u1"), person("goes", "u2")]) state = formReducer(state, { type: "addPerson", person: p });
    state = formReducer(state, { type: "addGuest", localId: "guest" });
    state = formReducer(state, { type: "assignAll", itemId: state.items[0].id });
    state = formReducer(state, { type: "onlyPeople", people: [person("again", "u1"), person("new", "u3")] });
    expect(state.participants.map((p) => p.userId)).toEqual(["u0", "u1", "u3"]);
    expect(state.items[0].assignedTo).not.toContain("goes");
    expect(state.items[0].assignedTo).toContain("stays");
  });
});
