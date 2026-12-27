// Bills with Charge lines for the route tests (spec #86): the bodies a page
// sends, and what is compared of the stored bill. Amounts are the reference case
// of the spec, or worked by hand beside the row. The people are test/payAgain.ts's.

import mongoose from "mongoose";
import * as t from "@/test/payAgain";

export type Line = { kind: string; name: string; value: number | string; unit: string; rule?: string | null; amount: number };
export type Parts = { items: number; lines: number[]; rounding?: number };
export type Person = { kind: string; userId?: string; name: string; amount: number; parts?: Parts };
export type Body = Record<string, unknown> & { chargeLines?: Line[]; participants: Person[]; totalPrice: number };
export type Stored = { _id: unknown; totalPrice: number; stage: string; chargeLines?: Line[]; wholeBaht?: boolean; participants: Person[] };

export const bills = () => t.db().collection("bills").find().toArray();
export const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

export const people = (rows: Array<[number, Parts | undefined]>): Person[] =>
  ([["Olive", t.olive], ["Ann", t.ann], ["Bob", t.bob]] as const).map(([name, id], i) => ({
    kind: "user",
    userId: String(id),
    name,
    amount: rows[i][0],
    ...(rows[i][1] ? { parts: rows[i][1] } : {}),
  }));

export const formItem = (name: string, price: number, who?: mongoose.Types.ObjectId) => ({
  items: name,
  qty: 1,
  unit_price: price,
  price,
  line_total: price,
  ...(who ? { splitMode: "single", assignedParticipantKeys: [`user:${who}`] } : {}),
});
export const dishes = [formItem("Crab", 500, t.olive), formItem("Rice", 300, t.ann), formItem("Soup", 200, t.bob)];

export const lines: Line[] = [
  { kind: "food_discount", name: "ส่วนลด", value: 100, unit: "baht", rule: "in_proportion", amount: 100 },
  { kind: "service_charge", name: "ค่าบริการ", value: 10, unit: "percent", rule: "in_proportion", amount: 90 },
  { kind: "vat", name: "VAT", value: 7, unit: "percent", rule: "in_proportion", amount: 69.3 },
  { kind: "fee", name: "ค่าส่ง", value: 40, unit: "baht", rule: "equally", amount: 40 },
];
export const withoutRules = lines.map(({ kind, name, value, unit, amount }) => ({ kind, name, value, unit, amount }));

/** The reference case, by item: Olive (Owner) 542.99, Ann 331.12, Bob 225.19. */
export const byItem = (over: Partial<Body> = {}): Body => ({
  title: "Dinner",
  description: "",
  splitType: "personal",
  totalPrice: 1099.3,
  items: dishes,
  chargeLines: lines,
  wholeBaht: false,
  participants: people([
    [542.99, { items: 500, lines: [-50, 45, 34.65, 13.34] }],
    [331.12, { items: 300, lines: [-30, 27, 20.79, 13.33] }],
    [225.19, { items: 200, lines: [-20, 18, 13.86, 13.33] }],
  ]),
  ...over,
});

/** The same bill at 50, 30 and 20 percent. */
export const byPercent = (over: Partial<Body> = {}): Body =>
  byItem({
    splitType: "percentage",
    chargeLines: withoutRules,
    participants: people([
      [549.65, { items: 500, lines: [-50, 45, 34.65, 20] }],
      [329.79, { items: 300, lines: [-30, 27, 20.79, 12] }],
      [219.86, { items: 200, lines: [-20, 18, 13.86, 8] }],
    ]),
    ...over,
  });

/**
 * The same bill split equally. By hand, over three: items 333.34, 333.33, 333.33;
 * -100 = 33.34, 33.33, 33.33; 90 = 30 each; 69.30 = 23.10 each; 40 = 13.34, 13.33, 13.33.
 */
export const equalPeople = people([
  [366.44, { items: 333.34, lines: [-33.34, 30, 23.1, 13.34] }],
  [366.43, { items: 333.33, lines: [-33.33, 30, 23.1, 13.33] }],
  [366.43, { items: 333.33, lines: [-33.33, 30, 23.1, 13.33] }],
]);
export const equally = (over: Partial<Body> = {}): Body =>
  byItem({ splitType: "equal", chargeLines: withoutRules, participants: equalPeople, ...over });

export const chargesOf = (bill: Stored) => ({
  totalPrice: bill.totalPrice,
  chargeLines: bill.chargeLines,
  wholeBaht: bill.wholeBaht,
  people: bill.participants.map(({ name, amount, parts }) => ({ name, amount, parts })),
});
export const sentCharges = (body: Body) => ({
  totalPrice: body.totalPrice,
  chargeLines: body.chargeLines,
  wholeBaht: body.wholeBaht,
  people: body.participants.map(({ name, amount, parts }) => ({ name, amount, parts })),
});
