// Proves a read against the receipt's own total. Pure, in whole satang.
//
// The items, the cancelled rows and the charges under them must add up to the
// printed total. A read that does is right whatever the OCR did to the layout:
// Typhoon often prints each label beside the NEXT line's amount, and a receipt
// may show a VAT that its prices already hold. A read that does not is never
// "corrected" here: the caller shows it as unproven.
import { calculateCharges, MAX_CHARGE_LINES, MAX_CHARGE_NAME, type ChargeInputKind, type ChargeUnit } from "@/lib/charges";
import { absSatang, addSatang, fromSatang, subtractSatang, toSatang } from "@/lib/money";
import { compactForCompare, type ReceiptItem } from "./amounts";
import { summaryReadings, type SummaryCharge } from "./summary";

/** A row that takes something back: "-1  Thai Tea  -45.00". `amount` is positive. */
export type VoidRow = { name: string; amount: number };

/** A Charge line as the create form adds it. */
export type ReceiptCharge = { kind: ChargeInputKind; name: string; value: string; unit: ChargeUnit; /** The percent the receipt prints beside an amount it does not quite give. */ printedPercent?: number };

export type ProvenRead = { items: ReceiptItem[]; charges: ReceiptCharge[]; total: number };

/** A shop rounds the bill to whole baht at most; more than that is a row that was read wrong. */
const ROUNDING_BELOW = toSatang(1);

const NAMES: Record<SummaryCharge["kind"], string> = { service_charge: "ค่าบริการ", vat: "VAT", fee: "ค่าส่ง", food_discount: "ส่วนลด", fee_discount: "ลดค่าส่ง" };

/** Takes each cancelled row off the row it cancels; one that cancels no single row is a discount. */
function withoutCancelled(items: ReceiptItem[], voids: VoidRow[]): { items: ReceiptItem[]; discounts: SummaryCharge[] } {
  const left = items.map((item) => ({ ...item }));
  const discounts: SummaryCharge[] = [];
  for (const gone of voids) {
    const amount = toSatang(gone.amount);
    const fits = (item: ReceiptItem) => {
      const line = toSatang(item.line_total);
      const unit = line / item.qty;
      return line >= amount && Number.isInteger(unit) && amount % unit === 0;
    };
    const same = left.findLastIndex((item) => fits(item) && compactForCompare(item.name) === compactForCompare(gone.name));
    if (same === -1) {
      discounts.push({ kind: "food_discount", label: `ยกเลิก ${gone.name}`, amount: gone.amount });
      continue;
    }
    const item = left[same];
    const unit = toSatang(item.line_total) / item.qty;
    const rest = subtractSatang(toSatang(item.line_total), amount);
    if (rest === 0) left.splice(same, 1);
    else left[same] = { ...item, qty: rest / unit, line_total: fromSatang(rest) };
  }
  return { items: left, discounts };
}

/** The charges as lines of a bill: each under a name of its own, in percent when that gives the printed amount. */
function asLines(charges: SummaryCharge[], itemsTotal: number): ReceiptCharge[] | null {
  if (charges.length > MAX_CHARGE_LINES) return null;
  const used = new Set<string>();
  const lines = charges.map((charge): ReceiptCharge => {
    const own = (used.has(NAMES[charge.kind]) || (charge.kind === "fee" && charge.label) ? charge.label : "") || NAMES[charge.kind];
    let name = own.slice(0, MAX_CHARGE_NAME);
    for (let n = 2; used.has(name); n++) name = `${own.slice(0, MAX_CHARGE_NAME - 4)} ${n}`;
    used.add(name);
    const inPercent = charge.percent !== undefined && charge.kind !== "fee" && charge.kind !== "fee_discount";
    return { kind: charge.kind, name, value: String(inPercent ? charge.percent : charge.amount), unit: inPercent ? "percent" : "baht" };
  });
  // A shop may leave some dishes out of its 10%: then the printed amount is kept, not the percent.
  for (let round = 0; round <= lines.length; round++) {
    const amounts = workOut(itemsTotal, lines);
    if (!amounts) return null;
    const wrong = lines.findIndex((line, i) => line.unit === "percent" && toSatang(amounts.lines[i].amount) !== toSatang(charges[i].amount));
    if (wrong === -1) return lines;
    lines[wrong] = { ...lines[wrong], unit: "baht", value: String(charges[wrong].amount), printedPercent: charges[wrong].percent };
  }
  return null;
}

/** Whether a VAT can be part of the total: 7% on top of 400 is 28.00, but inside it at most 26.17. */
function isVatInPrices(charges: SummaryCharge[], total: number): boolean {
  return charges.every(({ kind, percent = 7, amount }) => kind !== "vat" || amount * (100 + percent) <= total * percent + percent);
}

function workOut(itemsTotal: number, lines: ReceiptCharge[]) {
  const result = calculateCharges({
    splitType: "equal",
    items: [{ price: itemsTotal, assignedTo: [] }],
    lines,
    typedTotal: null,
    participants: [{ key: "all" }],
    ownerKey: "all",
    wholeBaht: false,
  });
  return result.ok ? result : null;
}

/**
 * The read with its charges when it adds up to the receipt's total, else null.
 * `summary` is the text the charges and the total are looked for in; `total` is
 * one read elsewhere (by the text model), used when the text gives none.
 */
export function proveRead(items: ReceiptItem[], voids: VoidRow[], summary: string, total: number | null = null): ProvenRead | null {
  if (items.length === 0) return null;
  const read = withoutCancelled(items, voids);
  const itemsTotal = fromSatang(addSatang(...read.items.map((item) => toSatang(item.line_total))));
  for (const reading of summaryReadings(summary)) {
    const printed = reading.total ?? total;
    if (printed === null || !(printed > 0)) continue;
    const all = [...read.discounts, ...reading.charges].filter((charge) => charge.amount > 0);
    // Only a VAT may be printed for information, already in the prices. Any other charge has to count.
    const inPrices = all.filter((charge) => charge.kind !== "vat");
    // What a VAT line does is read from the sum that fits best, not from the first that is close.
    let best: { gap: number; read: ProvenRead } | null = null;
    for (const charges of all.some((charge) => charge.kind === "vat") && isVatInPrices(all, printed) ? [all, inPrices] : [all]) {
      const signed = charges.map((charge) => (charge.kind === "food_discount" || charge.kind === "fee_discount" ? subtractSatang(0, toSatang(charge.amount)) : toSatang(charge.amount)));
      const gap = subtractSatang(toSatang(printed), addSatang(toSatang(itemsTotal), ...signed));
      if (absSatang(gap) >= ROUNDING_BELOW) continue;
      // Something larger than everything added up ("PromptPay 428.00" under "Total 400.00") was paid instead.
      const before = addSatang(toSatang(itemsTotal), ...signed.filter((amount) => amount > 0));
      if (subtractSatang(toSatang(reading.largest), before) >= ROUNDING_BELOW) continue;
      // Every other amount has to be a sum known here ("Signature 756.00"): "Points -40.00" or "Corkage 40.00" is not.
      const known = [printed, itemsTotal].map(toSatang);
      if (reading.unknown.some((amount) => !known.includes(toSatang(amount)))) continue;
      if (reading.cashPaid !== null && toSatang(reading.cashPaid) !== toSatang(printed)) continue;
      const lines = asLines(charges, itemsTotal);
      if (lines && (!best || absSatang(gap) < best.gap)) best = { gap: absSatang(gap), read: { items: read.items, charges: lines, total: printed } };
    }
    if (best) return best.read;
  }
  return null;
}

export type ProvenSummary = ProvenRead & { itemsTotal: number };

/**
 * When the dishes do not add up but the lines under them do among themselves
 * (the printed food total and the charges make the printed total) and the dishes come to less, the read
 * lost a dish: the charges can be used, and what the dishes lack is known.
 */
export function proveSummary(items: ReceiptItem[], voids: VoidRow[], summary: string): ProvenSummary | null {
  if (items.length === 0) return null;
  for (const { itemsTotal } of summaryReadings(summary)) {
    if (itemsTotal === null || !(itemsTotal > 0)) continue;
    const asOne: ReceiptItem = { name: "food", qty: 1, unit_price: itemsTotal, line_total: itemsTotal };
    const proven = proveRead([asOne], [], summary);
    if (!proven) continue;
    const left = withoutCancelled(items, voids);
    // A cancelled row without its dish is part of what was lost: how much is missing is not known.
    if (left.discounts.length > 0) return null;
    // With a VAT alone, the food total may be printed before a VAT the prices hold: the two cannot be told apart.
    if (proven.charges.length > 0 && proven.charges.every((charge) => charge.kind === "vat")) return null;
    const food = left.items;
    if (addSatang(...food.map((item) => toSatang(item.line_total))) >= toSatang(itemsTotal)) continue;
    return { items: food, charges: proven.charges, total: proven.total, itemsTotal };
  }
  return null;
}
