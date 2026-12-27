// The money of a bill that a page sends (spec #86, "Server"): the Bill total,
// the Shares, the Charge lines and the parts of each Share. Create, save a
// draft, update a draft and publish all go through settleBillMoney, and the
// Guest join through resplitEqually, so one place decides what is stored. The
// line amounts always come from lib/charges, never from the browser. A body
// without lines and without whole-baht rounding is settled as it was before
// Charge lines, and nothing new is stored on its bill.

import { applyEqualSplit, cleanMoney, itemsTotal } from "@/lib/billDraft";
import { hasCharges } from "@/lib/chargeView";
import { MAX_BILL_TOTAL, checkShares, type SplitType } from "@/lib/billParticipants";
import {
  MAX_CHARGE_LINES,
  MAX_CHARGE_NAME,
  calculateCharges,
  type ChargeKind,
  type ChargeLine,
  type ChargeLineInput,
  type ChargesInput,
  type ChargesProblem,
  type ChargeUnit,
  type ShareParts,
  type SplitRule,
} from "@/lib/charges";
import { absSatang, addSatang, formatAmount, fromSatang, moneyInSatang, nearestBahtSatang, toSatang } from "@/lib/money";

/** The fields of a request body that make up the money beside its items and people. */
export type MoneyBody = { totalPrice?: unknown; chargeLines?: unknown; wholeBaht?: unknown };

/** A line as it is stored and as a body sends it. */
export type StoredChargeLine = {
  kind: ChargeKind;
  name: string;
  /** What was typed; for an adjustment, its amount. */
  value: number;
  unit: ChargeUnit;
  /** By-item bills only. */
  rule?: SplitRule;
  /** As a receipt prints it: a discount is positive, only an adjustment can be negative. */
  amount: number;
};

/** The parts of one Share as stored: signed amounts, `lines` in the order of the bill's lines. */
export type StoredParts = Omit<ShareParts, "key" | "share">;

/** What a bill with lines or whole-baht rounding stores beside its total; absent on any other bill. */
export type StoredCharges = { chargeLines?: StoredChargeLine[]; wholeBaht?: boolean };

type Person = { userId?: string; amount: number; sentParts?: unknown };
type Settled<P> = Omit<P, "sentParts"> & { parts?: StoredParts };

export type MoneyResult<P> =
  | ({ ok: true; totalPrice: number; participants: Settled<P>[] } & StoredCharges)
  | { ok: false; message: string };

const MAX_SATANG = toSatang(MAX_BILL_TOTAL);

/** Shown to the Owner who changes more than the title and the note of a bill with lines or rounding. */
export const CHARGES_FIXED_TEXT =
  "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้ได้เฉพาะชื่อบิลและหมายเหตุ หากรายการหรือยอดผิด ให้ลบบิลแล้วสร้างใหม่";

/** The same for an Admin, who can still change names and payment statuses. */
export const CHARGES_FIXED_ADMIN_TEXT =
  "บิลที่มีค่าใช้จ่ายเพิ่มเติม ส่วนลด การปรับยอด หรือการปัดเศษ แก้รายการ ยอดเงิน หรือวิธีหารไม่ได้ แก้ได้เฉพาะชื่อบิล หมายเหตุ ชื่อผู้ร่วมบิล และสถานะการจ่าย";

const MALFORMED = "ข้อมูลยอดเงินของบิลไม่ถูกต้อง กรุณาโหลดหน้านี้ใหม่แล้วลองอีกครั้ง";
const LINES_OFF = "ยอดรวม หรือยอดของค่าใช้จ่ายและส่วนลด ไม่ตรงกับที่ระบบคำนวณ กรุณาตรวจรายการและยอดรวมแล้วลองอีกครั้ง";
const PARTS_OFF = "รายละเอียดยอดของแต่ละคนไม่ถูกต้อง กรุณาตรวจยอดแล้วลองอีกครั้ง";
const TOO_LARGE = "ยอดรวมสูงเกินกว่าที่ระบบรองรับ";

function problemText(problem: ChargesProblem, lines: ChargeLineInput[]): string {
  const about = (index: number, text: string) => {
    const name = lines[index]?.name;
    const known = typeof name === "string" && name.trim() !== "" && name.length <= MAX_CHARGE_NAME;
    return `${known ? `"${name}"` : `บรรทัดที่ ${index + 1}`}: ${text}`;
  };
  switch (problem.code) {
    case "too_many_lines":
      return `เพิ่มค่าบริการ ภาษี ค่าธรรมเนียม และส่วนลดได้ไม่เกิน ${MAX_CHARGE_LINES} บรรทัด`;
    case "line_name_too_long":
      return about(problem.lineIndex, `ชื่อยาวได้ไม่เกิน ${MAX_CHARGE_NAME} ตัวอักษร`);
    case "line_percent":
      return about(problem.lineIndex, "เปอร์เซ็นต์ต้องอยู่ระหว่าง 0 ถึง 100 และมีทศนิยมไม่เกิน 2 ตำแหน่ง");
    case "line_baht":
      return about(problem.lineIndex, `จำนวนเงินต้องอยู่ระหว่าง 0 ถึง ${formatAmount(MAX_BILL_TOTAL)} บาท และมีทศนิยมไม่เกิน 2 ตำแหน่ง`);
    case "total_not_positive":
      return "ยอดรวมต้องมากกว่า 0 บาท";
    case "food_discount_over_items":
      return "ส่วนลดค่าอาหารมากกว่ายอดรวมของรายการ กรุณาแก้ส่วนลดแล้วลองอีกครั้ง";
    case "rounding_negative_owner":
      return "ปัดเป็นบาทเต็มแล้วยอดของเจ้าของบิลติดลบ กรุณาปิดการปัดเศษแล้วลองอีกครั้ง";
    case "amount_too_large":
      return TOO_LARGE;
    default:
      return MALFORMED;
  }
}

/**
 * The lines of a body, or of a stored bill, as the calculation takes them. The
 * adjustment is not one of its inputs: the typed total makes it again, so only
 * its Split rule is read. A rule of null counts as left out.
 */
function toInput(rows: unknown[]): { lines: ChargeLineInput[]; adjustmentRule?: SplitRule } {
  const known = rows.map((row) => {
    if (typeof row !== "object" || row === null) return row as ChargeLineInput;
    const { kind, name, value, unit, rule } = row as Record<string, unknown>;
    return { kind, name, value, unit, ...(rule === undefined || rule === null ? {} : { rule }) } as ChargeLineInput;
  });
  const isAdjustment = (line: ChargeLineInput) => (line as { kind?: unknown } | null)?.kind === "adjustment";
  const adjustment = known.find(isAdjustment);
  return {
    lines: known.filter((line) => !isAdjustment(line)),
    ...(adjustment?.rule ? { adjustmentRule: adjustment.rule } : {}),
  };
}

function toStored(lines: ChargeLine[]): StoredChargeLine[] {
  return lines.map(({ kind, name, value, unit, rule, amount }) => ({
    kind,
    name,
    value,
    unit,
    ...(rule ? { rule } : {}),
    amount,
  }));
}

/** The sent lines say what the server worked out: the same lines, each at the same amount. */
function sameAmounts(sent: unknown[], lines: ChargeLine[]): boolean {
  return (
    sent.length === lines.length &&
    lines.every((line, index) => {
      const row = sent[index] as { kind?: unknown; amount?: unknown };
      return row.kind === line.kind && moneyInSatang(row.amount) === moneyInSatang(line.amount);
    })
  );
}

function withoutSentParts<P extends Person>(person: P): Settled<P> {
  const rest = { ...person };
  delete rest.sentParts;
  return rest;
}

/** Everyone's Share and parts on an equal bill; null when the lines do not leave a bill to split. */
function equalParts(
  input: Pick<ChargesInput, "items" | "lines" | "typedTotal" | "adjustmentRule" | "wholeBaht">,
  count: number,
  ownerIndex: number,
) {
  const result = calculateCharges({
    ...input,
    splitType: "equal",
    participants: Array.from({ length: count }, (_, index) => ({ key: String(index) })),
    ownerKey: String(ownerIndex),
  });
  if (!result.ok) return { ok: false as const, problems: result.problems };
  return {
    ok: true as const,
    lines: result.lines,
    people: result.participants.map(({ items, lines, rounding, share }) => ({
      amount: share,
      parts: { items, lines, ...(rounding === undefined ? {} : { rounding }) },
    })),
  };
}

/**
 * True when a person's part of a line can come from the calculation: no larger
 * than a bill can be (a sum of larger numbers is not exact), and not against
 * its line. One case may go against it: on a percent bill sent without lines,
 * the adjustment is today's Share less the items, both rounded, which leaves
 * the last person up to a satang per person on the other side.
 */
function isPartOfLine(satang: number, line: ChargeLine, against: number): boolean {
  if (!(absSatang(satang) <= MAX_SATANG)) return false;
  if (satang === 0 || (satang > 0 ? line.signedAmount > 0 : line.signedAmount < 0)) return true;
  return absSatang(satang) <= against;
}

type SentSplit = { lines: ChargeLine[]; wholeBaht: boolean; against: number; ownerId: string };

/**
 * Whether a person's Share is whole baht as lib/charges rounds it: nobody is
 * below zero before it, and everyone but the Owner has the nearest baht. The
 * Owner's rounding is what the others leave: the sums of the bill hold it.
 */
function isRounded(beforeRounding: number, share: number, isOwner: boolean): boolean {
  return beforeRounding >= 0 && (isOwner || share === nearestBahtSatang(beforeRounding));
}

/** The sent parts of one person, to the satang, when they have the right shape and sum to their Share. */
function readParts({ sentParts: sent, amount, userId }: Person, split: SentSplit): StoredParts | null {
  if (typeof sent !== "object" || sent === null) return null;
  const row = sent as { items?: unknown; lines?: unknown; rounding?: unknown };
  if (!Array.isArray(row.lines) || row.lines.length !== split.lines.length) return null;
  const rounded = row.rounding !== undefined;
  if (rounded && !split.wholeBaht) return null;

  // What is not money is NaN here and fails every comparison below.
  const items = moneyInSatang(row.items);
  const lines = row.lines.map(moneyInSatang);
  const rounding = rounded ? moneyInSatang(row.rounding) : 0;
  if (!(items >= 0 && items <= MAX_SATANG && absSatang(rounding) <= MAX_SATANG)) return null;
  if (!lines.every((part, index) => isPartOfLine(part, split.lines[index], split.against))) return null;
  const share = toSatang(amount);
  if (addSatang(items, ...lines, rounding) !== share) return null;
  if (split.wholeBaht && !isRounded(addSatang(items, ...lines), share, userId === split.ownerId)) return null;
  return { items: fromSatang(items), lines: lines.map(fromSatang), ...(split.wholeBaht ? { rounding: fromSatang(rounding) } : {}) };
}

/** Checks the split a page sent for a percent or by-item bill, and takes it over. */
function checkSentParts<P extends Person>(participants: P[], split: SentSplit, foodTotal: number): Settled<P>[] | null {
  const people: Array<Settled<P> & { parts: StoredParts }> = [];
  for (const person of participants) {
    const parts = readParts(person, split);
    if (!parts) return null;
    people.push({ ...withoutSentParts(person), parts });
  }
  const sumOf = (part: (parts: StoredParts) => number) => addSatang(...people.map((p) => moneyInSatang(part(p.parts))));
  if (sumOf((parts) => parts.items) !== toSatang(foodTotal)) return null;
  const linesHold = split.lines.every((line, index) => sumOf((parts) => parts.lines[index]) === moneyInSatang(line.signedAmount));
  return linesHold ? people : null;
}

/**
 * What a bill stores for the money of a request, or the sentence that refuses
 * it. `items` and `participants` are the cleaned rows that will be stored, each
 * person with the Share and the parts as sent. A bill that is opened (`draft`
 * false) must be whole. A draft may be half done: a Bill total of zero, and a
 * percent or by-item bill without any parts, are stored as they are; whatever
 * amounts and parts it does send are checked like those of an opened bill.
 */
export function settleBillMoney<P extends Person>(args: {
  body: MoneyBody;
  splitType: SplitType;
  items: Array<{ price: number }>;
  participants: P[];
  ownerId: string;
  draft: boolean;
}): MoneyResult<P> {
  const { body, splitType, participants, draft } = args;
  const { wholeBaht } = body;
  const sent = body.chargeLines ?? [];
  if (!Array.isArray(sent) || ![undefined, null, true, false].includes(wholeBaht as boolean)) {
    return { ok: false, message: MALFORMED };
  }

  const typed = cleanMoney(body.totalPrice);
  if (!hasCharges({ chargeLines: sent, wholeBaht })) {
    return settleWithoutCharges({ ...args, total: typed > 0 ? typed : itemsTotal(args.items) });
  }

  const { lines, adjustmentRule } = toInput(sent);
  const input = {
    items: args.items.map((item) => ({ price: item.price, assignedTo: [] })),
    lines,
    typedTotal: typed > 0 ? typed : null,
    ...(adjustmentRule ? { adjustmentRule } : {}),
  };
  // One person is enough for what the lines come to: it does not depend on the split.
  const amounts = calculateCharges({ ...input, splitType, participants: [{ key: "owner" }], ownerKey: "owner", wholeBaht: false });
  if (!amounts.ok) {
    const halfDone = amounts.problems.every((p) => p.code === "total_not_positive" || p.code === "food_discount_over_items");
    if (!draft || !halfDone) return { ok: false, message: problemText(amounts.problems[0], lines) };
  }
  if (!amounts.lines) return { ok: false, message: MALFORMED };
  const unnamed = lines.findIndex((line) => line.name.trim() === "");
  if (unnamed >= 0) return { ok: false, message: `บรรทัดที่ ${unnamed + 1}: กรุณาใส่ชื่อ` };
  // Refused also when the body says 0 for a bill that comes to something.
  const saysNothing = typed === 0 && amounts.billTotal > 0 && hasTypedTotal(body.totalPrice);
  if (saysNothing || !sameAmounts(sent, amounts.lines)) return { ok: false, message: LINES_OFF };
  // A draft's discount can hide items, or fees, that no bill can hold.
  if (amounts.itemsTotal > MAX_BILL_TOTAL || amounts.billTotal > MAX_BILL_TOTAL) return { ok: false, message: TOO_LARGE };

  const totalPrice = amounts.billTotal > 0 ? amounts.billTotal : 0;
  const stored = { totalPrice, chargeLines: toStored(amounts.lines), wholeBaht: wholeBaht === true };

  if (splitType === "equal") {
    const split = equalParts({ ...input, wholeBaht: stored.wholeBaht }, participants.length, participants.findIndex((p) => p.userId === args.ownerId));
    if (split.ok) {
      return { ok: true, ...stored, participants: participants.map((p, i) => ({ ...withoutSentParts(p), ...split.people[i] })) };
    }
    if (!draft) return { ok: false, message: problemText(split.problems[0], lines) };
    return { ok: true, ...stored, participants: applyEqualSplit(participants.map(withoutSentParts), totalPrice) };
  }

  if (draft && participants.every((p) => p.sentParts === undefined || p.sentParts === null)) {
    return { ok: true, ...stored, participants: participants.map(withoutSentParts) };
  }
  if (!draft || totalPrice > 0) {
    const check = checkShares(participants.map((p) => p.amount), totalPrice);
    if (!check.ok) return { ok: false, message: check.message };
  }
  const against = splitType === "percentage" && lines.length === 0 ? participants.length : 0;
  const people = checkSentParts(participants, { lines: amounts.lines, wholeBaht: stored.wholeBaht, against, ownerId: args.ownerId }, amounts.itemsTotal);
  return people ? { ok: true, ...stored, participants: people } : { ok: false, message: PARTS_OFF };
}

function hasTypedTotal(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/** A bill as it was before Charge lines: parts sent with it are left out. */
function settleWithoutCharges<P extends Person>(args: {
  splitType: SplitType;
  participants: P[];
  total: number;
  draft: boolean;
}): MoneyResult<P> {
  const { total } = args;
  const people = args.participants.map(withoutSentParts);
  const shared = args.splitType === "equal" ? applyEqualSplit(people, total) : people;
  if (args.draft) {
    if (total > MAX_BILL_TOTAL) return { ok: false, message: TOO_LARGE };
  } else {
    const check = checkShares(shared.map((p) => p.amount), total);
    if (!check.ok) return { ok: false, message: check.message };
  }
  return { ok: true, totalPrice: total, participants: shared };
}

/**
 * The Shares, parts and lines of a stored equal draft for the people on it now.
 * Null when there is nothing to part: a draft without Charge lines, or one too
 * half done to calculate. Its Shares are then the total split equally.
 */
export function resplitEqually(
  bill: { items: Array<{ price: number }>; totalPrice: number } & StoredCharges,
  count: number,
  ownerIndex: number,
): { chargeLines: StoredChargeLine[]; people: Array<{ amount: number; parts: StoredParts }> } | null {
  if (!hasCharges(bill)) return null;
  const split = equalParts(
    {
      items: bill.items.map((item) => ({ price: item.price, assignedTo: [] })),
      ...toInput(bill.chargeLines ?? []),
      typedTotal: bill.totalPrice,
      wholeBaht: bill.wholeBaht === true,
    },
    count,
    ownerIndex,
  );
  return split.ok ? { chargeLines: toStored(split.lines), people: split.people } : null;
}
