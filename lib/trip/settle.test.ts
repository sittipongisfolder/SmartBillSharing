import { describe, expect, it } from "vitest";
import { linesOf, moneyOfPeople, transfersFor, type TripBillMoney } from "@/lib/trip/settle";

const bill = (id: string, ownerId: string, shares: Record<string, number>): TripBillMoney => ({
  id, title: id, ownerId, shares: Object.entries(shares).map(([userId, amount]) => ({ userId, amount })),
});
const settle = (bills: TripBillMoney[], people: string[] = []) => transfersFor(moneyOfPeople(bills, people)).map((t) => `${t.from}>${t.to} ${t.amount}`);

const ROOM = bill("room", "A", { A: 1000, B: 1000, C: 1000 });
const MEAL = bill("meal", "B", { A: 300, B: 300, C: 300 });

describe("the example of spec #154", () => {
  it("is two transfers", () => expect(settle([ROOM, MEAL])).toEqual(["C>A 1300", "B>A 400"]));
  it("says what each paid and owes", () => {
    expect(moneyOfPeople([ROOM, MEAL], ["A", "B", "C", "D"])).toEqual([
      { userId: "A", paid: 3000, share: 1300, net: 1700 },
      { userId: "B", paid: 900, share: 1300, net: -400 },
      { userId: "C", paid: 0, share: 1300, net: -1300 },
      { userId: "D", paid: 0, share: 0, net: 0 },
    ]);
  });
  it("says where one person's sum comes from, without bills they are not on", () => {
    const drinks = bill("drinks", "A", { A: 50, B: 50 });
    expect(linesOf([ROOM, MEAL, drinks], "C")).toEqual([
      { billId: "room", title: "room", paid: 0, share: 1000 },
      { billId: "meal", title: "meal", paid: 0, share: 300 },
    ]);
    expect(linesOf([ROOM, MEAL], "B")[1]).toMatchObject({ paid: 900, share: 300 });
  });
});

describe("transfers", () => {
  it.each<[string, TripBillMoney[], string[]]>([
    ["no bill", [], []],
    ["one bill", [ROOM], ["B>A 1000", "C>A 1000"]],
    ["everyone even", [bill("1", "A", { A: 50, B: 50 }), bill("2", "B", { A: 50, B: 50 })], []],
    ["only one satang", [bill("1", "A", { A: 33.34, B: 0.01 })], ["B>A 0.01"]],
    ["100.00 by three", [bill("1", "A", { A: 33.34, B: 33.33, C: 33.33 })], ["B>A 33.33", "C>A 33.33"]],
    ["the Owner is not on their own bill", [bill("1", "A", { B: 70, C: 30 })], ["B>A 70", "C>A 30"]],
    ["equal sums settle between themselves", [bill("1", "A", { C: 100 }), bill("2", "B", { D: 60, E: 40 })], ["C>A 100", "D>B 60", "E>B 40"]],
  ])("%s", (_name, bills, expected) => expect(settle(bills, ["A", "B", "C"])).toEqual(expected));

  it("are the same whatever the order of the bills and the people", () => {
    const bills = [ROOM, MEAL, bill("x", "C", { A: 10.5, D: 20.25 }), bill("y", "D", { A: 1, B: 2, C: 3, D: 4 })];
    expect(settle([...bills].reverse(), ["D", "C", "B", "A"])).toEqual(settle(bills, ["A", "B", "C", "D"]));
  });
});

it("over many trips: every net becomes zero, with fewer transfers than people", () => {
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let trip = 0; trip < 1500; trip += 1) {
    const people = Array.from({ length: 2 + random(19) }, (_, i) => `p${String(i).padStart(2, "0")}`);
    const bills = Array.from({ length: random(9) }, (_, i) => {
      const on = people.filter(() => random(3) > 0);
      return bill(`b${i}`, people[random(people.length)], Object.fromEntries((on.length ? on : [people[0]]).map((id) => [id, random(random(2) ? 300 : 500_000) / 100])));
    });
    const money = moneyOfPeople(bills, people);
    const transfers = transfersFor(money);
    const satang = new Map(money.map((m) => [m.userId, Math.round(m.net * 100)]));
    expect([...satang.values()].reduce((a, b) => a + b, 0)).toBe(0);
    for (const t of transfers) {
      expect(t.amount).toBeGreaterThan(0);
      expect(t.from).not.toBe(t.to);
      satang.set(t.from, satang.get(t.from)! + Math.round(t.amount * 100));
      satang.set(t.to, satang.get(t.to)! - Math.round(t.amount * 100));
    }
    expect([...satang.values()].every((left) => left === 0)).toBe(true);
    expect(transfers.length).toBeLessThan(people.length);
    const senders = new Set(transfers.map((t) => t.from));
    expect(transfers.some((t) => senders.has(t.to))).toBe(false);
  }
});
