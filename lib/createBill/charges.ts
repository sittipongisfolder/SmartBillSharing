// The Charge lines of the create form (spec #86): the cards the Owner fills in,
// and what lib/charges, the one calculation, makes of them.
import { calculateCharges, type ChargeLine, type ChargesProblem, type ChargesResult, type ChargeUnit } from "@/lib/charges";
import { formatAmount, normalizeMoneyText, toSatang } from "@/lib/money";
import { lineTotal, type TotalResult } from "./total";
import type { BillInput, ChargeRow, Participant } from "./types";

type NewCharge = Omit<ChargeRow, "id">;

/** The lines with a button of their own, as they are added: nothing typed yet. */
export const QUICK_CHARGES: readonly NewCharge[] = [
  { kind: "service_charge", name: "ค่าบริการ", unit: "percent", value: "" },
  { kind: "vat", name: "VAT", unit: "percent", value: "" },
  { kind: "fee", name: "ค่าส่ง", unit: "baht", value: "" },
  { kind: "food_discount", name: "ส่วนลด", unit: "baht", value: "" },
];

/** Whether the form already has this line: the same kind under the same name. */
export function hasCharge(lines: ChargeRow[], charge: Pick<ChargeRow, "kind" | "name">): boolean {
  return lines.some((line) => line.kind === charge.kind && line.name === charge.name);
}

/**
 * What a line's field keeps of what was typed: the text of any money field
 * ("10." stays). A key that would make a percent over 100 is not taken.
 */
export function chargeText(unit: ChargeUnit, raw: string, before: string): string {
  const text = normalizeMoneyText(raw);
  return unit === "percent" && Number(text) > 100 ? before : text;
}

export type FormCharges = {
  result: ChargesResult;
  /** Whether the bill has any line, so is sent with them. */
  charged: boolean;
  lines: ChargeLine[];
  lineAmounts: Record<string, number>;
  /** Missing when the items or the lines cannot be added up. */
  total?: TotalResult;
  problem: ChargesProblem | null;
};

/** The ones that are about the lines; the others belong to the people and the percents. */
const LINE_PROBLEMS: Array<ChargesProblem["code"]> = ["total_not_positive", "food_discount_over_items", "negative_share", "amount_too_large"];

/** The form's lines worked out for the people on the bill, from the items that will be saved. */
export function chargesOf(input: BillInput, people: Participant[]): FormCharges {
  const filled = (input.lines ?? []).filter((line) => line.value !== "");
  const owner = people.find((p) => p.localId === input.ownerKey) ?? people[0];
  const result = calculateCharges({
    splitType: input.splitType,
    items: input.items.filter((row) => row.name.trim()).map((row) => ({ price: lineTotal(row), assignedTo: row.assignedTo })),
    lines: filled.map(({ kind, name, value, unit, rule }) => ({ kind, name, value, unit, ...(rule ? { rule } : {}) })),
    typedTotal: input.typedTotal !== null && input.typedTotal > 0 ? input.typedTotal : null,
    ...(input.adjustmentRule ? { adjustmentRule: input.adjustmentRule } : {}),
    participants: people.map((p) => ({ key: p.localId, percent: input.percent[p.localId] })),
    ownerKey: owner?.localId ?? "",
    wholeBaht: false,
  });

  const lines = result.lines ?? [];
  const adjustment = lines.find((line) => line.kind === "adjustment");
  // The adjustment of a typed total is a line too, also when it is the only one.
  const charged = filled.length > 0 || adjustment !== undefined;
  const first = result.ok ? null : result.problems[0];
  const isAboutLines = charged && first !== null && LINE_PROBLEMS.includes(first.code);
  // With no priced item yet the bill is empty, not over-discounted.
  const isEmpty = first?.code === "total_not_positive" && !((result.itemsTotal ?? 0) > 0);

  return {
    result,
    charged,
    lines,
    lineAmounts: Object.fromEntries(filled.map((line, index) => [line.id, lines[index]?.signedAmount ?? 0])),
    ...(result.lines
      ? {
          total: {
            itemsSum: result.itemsTotal,
            total: toSatang(result.billTotal) > 0 ? result.billTotal : 0,
            typed: adjustment !== undefined,
            difference: adjustment?.amount ?? 0,
          },
        }
      : {}),
    problem: isAboutLines && !isEmpty ? first : null,
  };
}

/** The sentence for a problem of the lines. */
export function chargeProblemText(problem: ChargesProblem, people: Participant[]): string {
  switch (problem.code) {
    case "food_discount_over_items":
      return `ส่วนลดมากกว่ายอดรวมของรายการ ${formatAmount(problem.amount)} บาท กรุณาลดส่วนลดลง`;
    case "negative_share": {
      const name = people.find((p) => p.localId === problem.participantKey)?.name ?? "";
      return `ส่วนที่ลดแบบเท่ากันมากกว่ายอดของ ${name} กรุณาเปลี่ยนเป็นตามสัดส่วน หรือลดส่วนลดลง`;
    }
    case "amount_too_large":
      return "ยอดรวมสูงเกินกว่าที่ระบบรองรับ";
    default:
      return "ส่วนลดทำให้ยอดรวมบิลไม่เหลือให้หาร ยอดรวมต้องมากกว่า 0 บาท กรุณาลดส่วนลดลง";
  }
}
