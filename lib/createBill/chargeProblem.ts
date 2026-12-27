// What the form says when the lines leave no bill: the sentence, and the
// discounts it is about. Every way out in the sentence was tried with
// calculateCharges first, so none is offered that does not solve the problem.
import { calculateCharges, type ChargeLine, type ChargesInput, type ChargesProblem, type SplitRule } from "@/lib/charges";
import { formatAmount } from "@/lib/money";

export type FormChargeProblem = {
  code: ChargesProblem["code"];
  message: string;
  /** The ids of the discounts at fault: their fields are marked. */
  marked: string[];
};

const isDiscount = (line: { kind: ChargeLine["kind"] }) => line.kind === "food_discount" || line.kind === "fee_discount";
const otherRule = (rule: SplitRule | null): SplitRule => (rule === "equally" ? "in_proportion" : "equally");
const listed = (lines: Array<{ name: string }>) => lines.map((line) => `"${line.name}"`).join(", ");

/**
 * Whether the Split rule of a line that lowers the bill can take more from a
 * person than they have: equally does from one who ate little; in proportion
 * does when what it takes back was split equally. The food's own discount in
 * proportion never does.
 */
function canOvertake(line: ChargeLine, lines: ChargeLine[]): boolean {
  if (line.signedAmount >= 0) return false;
  const raising = lines.filter((other) => other.signedAmount > 0);
  if (line.kind === "fee_discount") return raising.some((fee) => fee.kind === "fee" && fee.rule !== line.rule);
  return line.rule === "equally" || (line.kind === "adjustment" && raising.some((other) => other.rule === "equally"));
}

type NegativeShare = Extract<ChargesProblem, { code: "negative_share" }>;

function negativeShare(problem: NegativeShare, input: ChargesInput, lines: ChargeLine[], ids: string[], name: string): FormChargeProblem {
  // The adjustment, when there is one, comes after the lines of the input.
  const withOtherRule = (places: number[]): ChargesInput => ({
    ...input,
    lines: input.lines.map((line, place) => (places.includes(place) ? { ...line, rule: otherRule(lines[place].rule) } : line)),
    ...(places.includes(input.lines.length) ? { adjustmentRule: otherRule(lines[input.lines.length].rule) } : {}),
  });
  const without = (places: number[]): ChargesInput => ({ ...input, lines: input.lines.map((line, place) => (places.includes(place) ? { ...line, value: "0" } : line)) });
  const solves = (changed: ChargesInput) => calculateCharges(changed).ok;
  /** The other rule leaves this person better off. */
  const helps = (changed: ChargesInput) => {
    const result = calculateCharges(changed);
    const left = result.ok ? undefined : result.problems.find((p) => p.code === "negative_share" && p.participantKey === problem.participantKey);
    return left?.code !== "negative_share" || left.amount > problem.amount;
  };

  const all = lines.map((_, place) => place);
  const faults = all.filter((place) => canOvertake(lines[place], lines) && helps(withOtherRule([place])));
  const cards = faults.filter((place) => place < ids.length);
  const discounts = all.filter((place) => isDiscount(lines[place]));

  const ways: string[] = [];
  if (faults.length > 0 && solves(withOtherRule(faults))) {
    const to = (rule: SplitRule, label: string) => {
      const switched = faults.map((place) => lines[place]).filter((line) => otherRule(line.rule) === rule);
      return switched.length > 0 ? [`${listed(switched)} เป็น${label}`] : [];
    };
    ways.push(`เปลี่ยนวิธีแบ่ง ${[...to("equally", "เท่ากัน"), ...to("in_proportion", "ตามสัดส่วน")].join(" และ ")}`);
  }
  const lower = [cards, discounts].find((places) => places.length > 0 && solves(without(places)));
  if (lower) ways.push(`ลดยอดของ ${listed(lower.map((place) => lines[place]))}`);
  if (input.typedTotal !== null && solves({ ...input, typedTotal: null })) ways.push("ใช้ยอดที่คิดได้");
  if (ways.length === 0) ways.push(input.typedTotal === null ? "ลดส่วนลดลง" : "ลดส่วนลดลง และใช้ยอดที่คิดได้");

  return {
    code: problem.code,
    message: `ยอดของ ${name} ติดลบ ${formatAmount(-problem.amount)} บาท กรุณา${ways.join(" หรือ")}`,
    marked: cards.map((place) => ids[place]),
  };
}

/** `lines` are those of the result, `ids` the cards of the input's lines, in their order. */
export function explainProblem(problem: ChargesProblem, input: ChargesInput, lines: ChargeLine[], ids: string[], nameOf: (key: string) => string): FormChargeProblem {
  const { code } = problem;
  // A Share is below zero before any rounding: the ways out are tried without it.
  if (code === "negative_share") return negativeShare(problem, { ...input, wholeBaht: false }, lines, ids, nameOf(problem.participantKey));
  if (code === "rounding_negative_owner") {
    return { code, message: `ปัดเป็นบาทเต็มแล้วยอดของเจ้าของบิลติดลบ ${formatAmount(-problem.amount)} บาท กรุณาปิดการปัดเศษ`, marked: [] };
  }
  if (code === "amount_too_large") return { code, message: "ยอดรวมสูงเกินกว่าที่ระบบรองรับ", marked: [] };
  // A discount on the fees never takes from the food.
  const marked = ids.filter((_, place) => lines[place]?.kind === "food_discount" && lines[place].signedAmount < 0);
  const message =
    code === "food_discount_over_items"
      ? `ส่วนลดมากกว่ายอดรวมของรายการ ${formatAmount(problem.amount)} บาท กรุณาลดส่วนลดลง`
      : "ส่วนลดทำให้ยอดรวมบิลไม่เหลือให้หาร ยอดรวมต้องมากกว่า 0 บาท กรุณาลดส่วนลดลง";
  return { code, message, marked };
}
