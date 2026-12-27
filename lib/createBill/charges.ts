// The Charge lines of the create form (spec #86): the cards the Owner fills in,
// and what lib/charges, the one calculation, makes of them.
import { ADJUSTMENT_NAME, MAX_CHARGE_LINES, MAX_CHARGE_NAME, calculateCharges, type ChargeLine, type ChargesInput, type ChargesProblem, type ChargesResult, type ChargeUnit } from "@/lib/charges";
import { moneyInSatang, normalizeMoneyText, toSatang } from "@/lib/money";
import { explainProblem, type FormChargeProblem } from "./chargeProblem";
import { lineTotal, type TotalResult } from "./total";
import type { BillInput, ChargeRow, Participant } from "./types";

export type NewCharge = Omit<ChargeRow, "id">;

/** The lines with a button of their own, as they are added: nothing typed yet. */
export const QUICK_CHARGES: readonly NewCharge[] = [
  { kind: "service_charge", name: "ค่าบริการ", unit: "percent", value: "" },
  { kind: "vat", name: "VAT", unit: "percent", value: "" },
  { kind: "fee", name: "ค่าส่ง", unit: "baht", value: "" },
  { kind: "food_discount", name: "ส่วนลด", unit: "baht", value: "" },
];

/** A line in baht under a name of the Owner's own: a fee, or a discount on the fees. */
export function namedCharge(name: string, isDiscount: boolean): NewCharge {
  return { kind: isDiscount ? "fee_discount" : "fee", name, unit: "baht", value: "" };
}

/** The names to tap under "อื่น ๆ". */
export const SUGGESTED_CHARGES: readonly NewCharge[] = [
  ...["ค่าแพลตฟอร์ม", "ค่าออเดอร์ขั้นต่ำ", "ค่าบรรจุภัณฑ์", "ทิปพนักงาน/ไรเดอร์"].map((name) => namedCharge(name, false)),
  namedCharge("ส่วนลดค่าส่ง", true),
];

export type Preset = {
  id: "restaurant" | "delivery";
  name: string;
  /** What it adds, in a few words. */
  about: string;
  charges: readonly [NewCharge, NewCharge];
};

const [SERVICE_CHARGE, VAT, DELIVERY_FEE, DISCOUNT] = QUICK_CHARGES;
export const PRESETS: readonly Preset[] = [
  { id: "restaurant", name: "ร้านอาหาร", about: "ค่าบริการ 10% + VAT 7%", charges: [{ ...SERVICE_CHARGE, value: "10" }, { ...VAT, value: "7" }] },
  { id: "delivery", name: "Delivery", about: "ค่าส่ง + ส่วนลด", charges: [DELIVERY_FEE, DISCOUNT] },
];

const EMOJI = String.raw`\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]*`;
/** An emoji, whole, with what holds it together; or a character that shows as nothing: no width, a filler, a mark that turns the text round. */
const EMOJI_OR_HIDDEN = new RegExp(
  String.raw`(\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}|[0-9#*]\uFE0F?\u20E3|${EMOJI}(?:\u200D${EMOJI})*)|[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]`,
  "gu",
);
const withoutHidden = (name: string) => name.replace(EMOJI_OR_HIDDEN, (_, emoji?: string) => emoji ?? "");

/** Names that read the same: hidden characters, spaces, capitals and the two ways to type "ำ" make no difference. */
const plainName = (name: string) => withoutHidden(name).normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
const sameName = (a: string, b: string) => plainName(a) === plainName(b);

const quickOf = (name: string) => QUICK_CHARGES.find((quick) => sameName(quick.name, name));
const isQuick = (charge: Pick<ChargeRow, "kind" | "name">) => quickOf(charge.name)?.kind === charge.kind;

/**
 * Whether the form already has this line. A quick line is looked for by its kind
 * too: a stored draft can hold another line of its name. Any other name is there once.
 */
export function hasCharge(lines: ChargeRow[], charge: Pick<ChargeRow, "kind" | "name">): boolean {
  return lines.some((line) => sameName(line.name, charge.name) && (!isQuick(charge) || line.kind === charge.kind));
}

/** Line breaks as spaces, nothing in front. */
const oneLine = (raw: string) => raw.replace(/[\r\n\t\u2028\u2029]+/g, " ").trimStart();

/**
 * What the name field keeps of what was typed: one line of at most 40
 * characters, counted as the server does (String.length), no emoji cut in half.
 */
export function chargeName(raw: string): string {
  return oneLine(raw).slice(0, MAX_CHARGE_NAME).replace(/[\uD800-\uDBFF]$/, "");
}

/** Whether the name field took less than was typed. */
export function isNameCut(raw: string): boolean {
  return chargeName(raw) !== oneLine(raw);
}

/** Why the Owner cannot name a line of their own so; "" when they can. */
export function nameProblem(lines: ChargeRow[], name: string): string {
  if (plainName(name) === "") return "กรุณาใส่ชื่อ";
  if (lines.some((line) => sameName(line.name, name))) return `มี "${withoutHidden(name).trim()}" อยู่แล้ว กรุณาใช้ชื่ออื่น`;
  const quick = quickOf(name);
  if (quick) return `"${quick.name}" มีปุ่มของตัวเอง กรุณากดปุ่ม "${quick.name}" ด้านบน`;
  if (sameName(name, ADJUSTMENT_NAME)) return `"${ADJUSTMENT_NAME}" ระบบคิดให้เอง กรุณาพิมพ์ยอดตามใบเสร็จในช่อง "ยอดรวมบิล"`;
  return "";
}

/** Whether no line can be added. Every card counts, an empty one too: filled in later it would be the eleventh line. */
export function isFull(lines: ChargeRow[]): boolean {
  return lines.length >= MAX_CHARGE_LINES;
}

/**
 * The lines a bill has after a receipt was read: the receipt's own charges, none
 * when its printed total is used without any or the person took them all off, else the ones that were there.
 */
export function linesAfterRead<Line>(read: Line[], total: number | null, before: Line[], hadCharges = false): Line[] {
  return read.length > 0 || total !== null || hadCharges ? read : before;
}

/** The lines with one more; the same list when it cannot be added. */
export function withNewCharge(lines: ChargeRow[], charge: NewCharge, id: string): ChargeRow[] {
  const name = withoutHidden(chargeName(charge.name)).trim();
  const refused = isQuick(charge) ? hasCharge(lines, charge) : nameProblem(lines, name) !== "";
  return isFull(lines) || refused ? lines : [...lines, { ...charge, name, id }];
}

const missingOf = (lines: ChargeRow[], preset: Preset) => preset.charges.filter((charge) => !hasCharge(lines, charge));

const hasRoom = (lines: ChargeRow[], preset: Preset) => lines.length + missingOf(lines, preset).length <= MAX_CHARGE_LINES;

/**
 * The lines with those of a preset: the ones that are missing are added, one
 * that is there and still empty gets the preset's value, a typed value stays.
 * The same list when nothing changes, or when they do not all fit: half a
 * preset would pass for a whole one.
 */
export function withPreset(lines: ChargeRow[], preset: Preset, ids: string[]): ChargeRow[] {
  if (!hasRoom(lines, preset)) return lines;
  const missing = missingOf(lines, preset);
  const valueFor = (line: ChargeRow) => preset.charges.find((charge) => charge.kind === line.kind && charge.name === line.name)?.value;
  const isFilled = (line: ChargeRow) => line.value === "" && !!valueFor(line);
  if (missing.length === 0 && !lines.some(isFilled)) return lines;
  return [
    ...lines.map((line) => (isFilled(line) ? { ...line, value: valueFor(line) ?? "" } : line)),
    ...missing.map((charge, index) => ({ ...charge, id: ids[index] })),
  ];
}

/** Why no line, or not a whole preset, can be added; "" while everything fits. */
export function roomNote(lines: ChargeRow[]): string {
  if (isFull(lines)) return `ครบ ${MAX_CHARGE_LINES} บรรทัดแล้ว ถ้าต้องการเพิ่มอีก กรุณาลบบรรทัดที่ไม่ใช้ก่อน`;
  const blocked = PRESETS.filter((preset) => !hasRoom(lines, preset)).map((preset) => preset.name);
  return blocked.length > 0 ? `เพิ่มได้ไม่เกิน ${MAX_CHARGE_LINES} บรรทัด ที่เหลือไม่พอสำหรับชุด ${blocked.join(" และ ")}` : "";
}

/** Whether a discount on the fees took off less than was typed, as the fees end at zero. */
export function isCutToFees(line: ChargeRow, amount: number | undefined): boolean {
  return line.kind === "fee_discount" && amount !== undefined && moneyInSatang(amount) !== moneyInSatang(-Number(line.value));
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
  /** Whether the bill has any line or whole-baht rounding, so is sent with lines and parts. */
  charged: boolean;
  lines: ChargeLine[];
  lineAmounts: Record<string, number>;
  /** Missing when the items or the lines cannot be added up. */
  total?: TotalResult;
  problem: FormChargeProblem | null;
};

/** The ones that are about the lines or the rounding; the others belong to the people and the percents. */
const LINE_PROBLEMS: Array<ChargesProblem["code"]> = ["total_not_positive", "food_discount_over_items", "negative_share", "rounding_negative_owner", "amount_too_large"];

/** The form's lines worked out for the people on the bill, from the items that will be saved. */
export function chargesOf(input: BillInput, people: Participant[]): FormCharges {
  const filled = (input.lines ?? []).filter((line) => line.value !== "");
  const owner = people.find((p) => p.localId === input.ownerKey) ?? people[0];
  const calculated: ChargesInput = {
    splitType: input.splitType,
    items: input.items.filter((row) => row.name.trim()).map((row) => ({ price: lineTotal(row), assignedTo: row.assignedTo })),
    lines: filled.map(({ kind, name, value, unit, rule }) => ({ kind, name, value, unit, ...(rule ? { rule } : {}) })),
    typedTotal: input.typedTotal !== null && input.typedTotal > 0 ? input.typedTotal : null,
    ...(input.adjustmentRule ? { adjustmentRule: input.adjustmentRule } : {}),
    participants: people.map((p) => ({ key: p.localId, percent: input.percent[p.localId] })),
    ownerKey: owner?.localId ?? "",
    wholeBaht: input.wholeBaht === true,
  };
  const result = calculateCharges(calculated);

  const lines = result.lines ?? [];
  const adjustment = lines.find((line) => line.kind === "adjustment");
  // The adjustment of a typed total is a line too, also when it is the only one.
  const charged = filled.length > 0 || adjustment !== undefined || calculated.wholeBaht;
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
    problem:
      isAboutLines && !isEmpty
        ? explainProblem(first, calculated, lines, filled.map((line) => line.id), (key) => people.find((p) => p.localId === key)?.name ?? "")
        : null,
  };
}
