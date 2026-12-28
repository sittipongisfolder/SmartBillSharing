// The lines under the items: total, charges, rounding. Pure.
import type { ChargeInputKind } from "@/lib/charges";
import { MONEY_2DP, SUMMARY_MONEY, cleanSpaces, round2, toNumber } from "./amounts";
import { isReceiptLabel } from "./labels";

const SUMMARY_MONEY_ONCE = new RegExp(MONEY_2DP);

export function findTotalFromText(text: string) {
  const lines = (text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const lastMoneyOnLine = (line: string) => {
    const matches = [...line.matchAll(SUMMARY_MONEY)];
    if (matches.length === 0) return null;
    return toNumber(matches[matches.length - 1][1], 0);
  };

  const priority = [
    /(grand\s*total|amount\s*net|ทั้งหมด|รวมทั้งสิ้น|ยอดสุทธิ)/i,
    /(?<!sub\s{0,3})\btotal\b/i,
    /(sub\s*total|subtotal|ยอดรวม|รวมสุทธิ|สุทธิ|รวม)/i,
  ];

  for (const re of priority) {
    for (const line of lines) {
      if (!re.test(line)) continue;
      const n = lastMoneyOnLine(line);
      if (n != null && n > 0) return round2(n);
    }
  }

  return null;
}

export type SummaryCharge = { kind: ChargeInputKind; label: string; amount: number; percent?: number };
/** One way to read the lines under the items: which amount belongs to which label. */
export type SummaryReading = {
  charges: SummaryCharge[];
  total: number | null;
  /** The largest amount printed that is not cash handed over: more than the total means the total is not what was paid. */
  largest: number;
  /** The food alone, as printed ("Sub Total", "ITEMS :24"). */
  itemsTotal: number | null;
  /** Amounts beside words that are not known here; each must turn out to be a sum already known. */
  unknown: number[];
  /** Cash handed over less the change; null when neither is printed. */
  cashPaid: number | null;
};

const ROUNDING = /round|ปัดเศษ/i;
/** Money handed over and given back. */
const CASH = /\bcash\b|tender|รับเงิน|เงินสด/i;
const CHANGE = /\bchange\b|ทอน/i;
/** Sums on the way, and what was handed over: neither a charge nor the total. */
const NOT_A_CHARGE = /before|vatable|ex(?:cl(?:uding|uded)?)?\.?\s*vat\s*(?:amount|total)|non[\s-]*vat|ก่อน|sub\s*total|saved|ประหยัด/i;
const ITEMS_TOTAL = /sub\s*total|^items\b|รวมค่าอาหาร|รวมราคา/i;
const CHARGES: Array<[SummaryCharge["kind"], RegExp]> = [
  ["fee_discount", /ลด.*ส่ง|ส่งฟรี|(?:delivery|shipping).*(?:discount|voucher|promo)|(?:discount|voucher|promo).*(?:delivery|shipping)|free\s*delivery/i],
  ["food_discount", /discount|\bdisc\b|voucher|coupon|\bpromo|ส่วนลด|คูปอง|โค้ดลด/i],
  ["service_charge", /service|\bs\.?\/?c\b|\bsvc\b|บริการ|เซอร์วิส/i],
  ["fee", /delivery|packag|platform|\btip\b|ค่าส่ง|ค่าจัดส่ง|ค่าบรรจุ|ค่าแพลตฟอร์ม|ค่าธรรมเนียม|small\s*order|ทิป/i],
];
const VAT = /\bvat\b|\btax\b|ภาษี/i;
const TOTAL = /\btotal\b|amount\s*(?:net|due)|net\s*(?:amount|total)|\bnet\b|balance\s*due|ยอดรวม|รวม|สุทธิ|ยอดชำระ|ยอดที่ต้องชำระ|ทั้งหมด/i;

/** Whether a line with this label sums up or charges, as far as the words known here tell. */
export const isSummaryLabel = (label: string): boolean =>
  isReceiptLabel(label) && [ROUNDING, NOT_A_CHARGE, ITEMS_TOTAL, CASH, VAT, TOTAL, ...CHARGES.map(([, words]) => words)].some((words) => words.test(label));

function readingOf(pairs: Array<{ label: string; amount: number }>): SummaryReading {
  const charges: SummaryCharge[] = [];
  let total: number | null = null;
  let largest = 0;
  let itemsTotal: number | null = null;
  const unknown: number[] = [];
  let cashPaid: number | null = null;
  for (const { label, amount } of pairs) {
    if (CHANGE.test(label) || CASH.test(label)) {
      cashPaid = round2((cashPaid ?? 0) + (CHANGE.test(label) ? -Math.abs(amount) : amount));
      continue;
    }
    largest = Math.max(largest, amount);
    if (ITEMS_TOTAL.test(label)) itemsTotal = round2(amount);
    // "Total after rounding" is a total; "Rounding" and "Before Rounding" are not.
    if (NOT_A_CHARGE.test(label) || (ROUNDING.test(label) && !TOTAL.test(label))) continue;
    const kind = CHARGES.find(([, words]) => words.test(label))?.[0];
    const percent = Number(label.match(/(\d{1,2}(?:\.\d{1,2})?)\s*%/)?.[1] ?? NaN);
    const read = { label: cleanSpaces(label.replace(/[:\s]+$/, "")), amount: Math.abs(amount), ...(percent > 0 ? { percent } : {}) };
    if (kind) charges.push({ kind, ...read });
    // "Total Vat Included" is the total; "Exclude VAT 7%" and "VAT included 7%" are the VAT.
    else if (VAT.test(label) && !/\btotal\b|รวมภาษี/i.test(label)) charges.push({ kind: "vat", ...read });
    // The last one printed is what was paid ("Total 460, Service 46, Net 506").
    else if (TOTAL.test(label) && amount > 0) total = round2(amount);
    else unknown.push(amount);
  }
  // Something off the delivery fee needs a fee as large; else it is off the food.
  const feesOf = (kind: ChargeInputKind) => charges.reduce((sum, charge) => (charge.kind === kind ? sum + charge.amount : sum), 0);
  if (round2(feesOf("fee_discount")) > round2(feesOf("fee"))) {
    for (const charge of charges) if (charge.kind === "fee_discount") charge.kind = "food_discount";
  }
  return { charges, total, itemsTotal, largest, unknown, cashPaid };
}

/**
 * The ways the lines can be read, the plain one first: each label with the
 * amount on its line; then the amounts moved up one line, as Typhoon prints a
 * slanted photo ("ITEMS :24 / Service charge 10% 3,405.00 / VAT 7% 340.50").
 * Which one is right is for the total to prove.
 */
export function summaryReadings(text: string): SummaryReading[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const last = [...line.matchAll(SUMMARY_MONEY)].at(-1);
      if (!last) return { label: line, amount: null };
      return { label: line.slice(0, last.index).trim(), amount: toNumber(last[1], 0) };
    });
  const amounts = lines.flatMap((line) => (line.amount === null ? [] : [line.amount]));
  const first = lines.findIndex((line) => line.amount !== null);
  if (first === -1) return [readingOf([])];

  // Every amount needs a label of its own, or a subtotal could pass for the total.
  const readings: SummaryReading[] = [];
  if (lines.every((line) => line.amount === null || line.label !== "")) {
    readings.push(readingOf(lines.flatMap(({ label, amount }) => (amount === null ? [] : [{ label, amount }]))));
    const shifted = lines.slice(Math.max(0, first - 1)).map((line) => line.label);
    if (first > 0 && shifted.length >= amounts.length) readings.push(readingOf(amounts.map((amount, i) => ({ label: shifted[i], amount }))));
  } else if (lines.slice(first).every((line) => line.label === "") && first >= amounts.length) {
    // Every label first, then every amount.
    readings.push(readingOf(amounts.map((amount, i) => ({ label: lines[first - amounts.length + i].label, amount }))));
  }
  return readings;
}

/**
 * A receipt without a table, cut at its first line that sums up or charges:
 * above it stand the dishes, from there on the summary. So no line is both.
 */
export function splitAtSummary(text: string): { dishes: string; summary: string } {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => {
    const amount = [...line.matchAll(SUMMARY_MONEY)].at(-1);
    if (!amount) return false;
    const label = line.slice(0, amount.index).trim();
    const isKnown = [ROUNDING, NOT_A_CHARGE, VAT, TOTAL, ...CHARGES.map(([, words]) => words)].some((words) => words.test(label));
    return isKnown && (label.includes("%") || isReceiptLabel(label));
  });
  // A label without an amount just above belongs to it: a slanted photo moves the amounts down one line.
  const from = start > 0 && !SUMMARY_MONEY_ONCE.test(lines[start - 1]) ? start - 1 : start;
  return start === -1 ? { dishes: text, summary: "" } : { dishes: lines.slice(0, start).join("\n"), summary: lines.slice(from).join("\n") };
}
