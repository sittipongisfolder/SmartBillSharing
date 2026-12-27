// Charge lines (spec #86, "The calculation"): from a bill's items, its lines and
// how it is split to every line's amount, the Bill total and the parts of each
// Share. The create form and the server both call calculateCharges, so the rules
// live here only. Everything runs in whole satang through lib/money.ts, whose
// splitters take no negative amount: a discount is split as a positive amount
// and its sign is put back after.
import { hasValue, percentShares } from "@/lib/createBill/percentShares";
import { MAX_AMOUNT, type PercentEntry, type SplitType } from "@/lib/createBill/types";
import {
  absSatang,
  addSatang,
  capSatang,
  fromSatang,
  nearestBahtSatang,
  percentPartOfSatang,
  proRataSatang,
  sharesMatchTotal,
  splitByItems,
  splitEqually,
  splitWithinCaps,
  subtractSatang,
  toSatang,
} from "@/lib/money";
import type {
  ChargeAmounts,
  ChargeInputKind,
  ChargeKind,
  ChargeLineInput,
  ChargeParticipant,
  ChargesInput,
  ChargesProblem,
  ChargesResult,
  ChargeUnit,
  SplitRule,
} from "./types";

export * from "./types";

/** The most lines an Owner can add; an adjustment is not counted. */
export const MAX_CHARGE_LINES = 10;
/** The most characters in a line's name. */
export const MAX_CHARGE_NAME = 40;
/** The name of the line a typed Bill total makes. */
export const ADJUSTMENT_NAME = "ปรับยอด";
const MAX_SATANG = toSatang(MAX_AMOUNT);

/** Per kind: the units it can be typed in, and its Split rule on a by-item bill until the Owner switches it. */
const KINDS = new Map<ChargeInputKind, { units: ChargeUnit[]; rule: SplitRule }>([
  ["service_charge", { units: ["percent", "baht"], rule: "in_proportion" }],
  ["vat", { units: ["percent", "baht"], rule: "in_proportion" }],
  ["fee", { units: ["baht"], rule: "equally" }],
  ["food_discount", { units: ["percent", "baht"], rule: "in_proportion" }],
  ["fee_discount", { units: ["baht"], rule: "equally" }],
]);

/** The units a line of this kind can be typed in. */
export function unitsOf(kind: ChargeInputKind): ChargeUnit[] {
  return KINDS.get(kind)?.units ?? [];
}

/** The Split rule of a line on a by-item bill until the Owner switches it. */
export function defaultRule(kind: ChargeKind): SplitRule {
  return kind === "adjustment" ? "in_proportion" : (KINDS.get(kind)?.rule ?? "in_proportion");
}

const RULES: SplitRule[] = ["in_proportion", "equally"];
const SPLIT_TYPES: SplitType[] = ["equal", "percentage", "personal"];
const NOTHING_TYPED: PercentEntry = { mode: "percent", percent: "", amount: "" };

type Line = {
  kind: ChargeKind;
  name: string;
  value: number;
  unit: ChargeUnit;
  rule: SplitRule;
  /** What the line adds to the Bill total, in satang. */
  signed: number;
};

/** A typed value of at most two decimals; NaN for a sign, a third decimal, text or nothing. */
function typedValue(value: unknown): number {
  if (typeof value !== "string" && typeof value !== "number") return NaN;
  const text = String(value).trim();
  return /^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(text) ? Number(text) : NaN;
}

/** Zero or more, with at most two decimals. */
function isMoney(amount: unknown): amount is number {
  return typeof amount === "number" && sharesMatchTotal([amount], amount);
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function lineProblem(line: ChargeLineInput, lineIndex: number): ChargesProblem | null {
  if (!isObject(line) || typeof line.name !== "string") return { code: "line_malformed", lineIndex };
  const kind = KINDS.get(line.kind);
  if (!kind) return { code: "line_kind", lineIndex };
  if (line.name.length > MAX_CHARGE_NAME) return { code: "line_name_too_long", lineIndex };
  if (!kind.units.includes(line.unit)) return { code: "line_unit", lineIndex };
  if (line.rule !== undefined && !RULES.includes(line.rule)) return { code: "line_rule", lineIndex };
  const value = typedValue(line.value);
  if (line.unit === "percent") return value <= 100 ? null : { code: "line_percent", lineIndex };
  return value <= MAX_AMOUNT ? null : { code: "line_baht", lineIndex };
}

/** A field that is not even the right shape: the other checks cannot read the input. */
function malformedField(input: ChargesInput): ChargesProblem | null {
  if (!isObject(input)) return { code: "malformed", field: "input" };
  if (!SPLIT_TYPES.includes(input.splitType)) return { code: "malformed", field: "splitType" };
  for (const field of ["items", "lines", "participants"] as const) {
    if (!Array.isArray(input[field])) return { code: "malformed", field };
  }
  return typeof input.wholeBaht === "boolean" ? null : { code: "malformed", field: "wholeBaht" };
}

/** What stops the lines and the Bill total from being worked out. */
function amountProblems(input: ChargesInput): ChargesProblem[] {
  const problems: ChargesProblem[] = [];
  if (input.lines.length > MAX_CHARGE_LINES) problems.push({ code: "too_many_lines" });
  input.lines.forEach((line, index) => {
    const problem = lineProblem(line, index);
    if (problem) problems.push(problem);
  });
  if (input.adjustmentRule !== undefined && !RULES.includes(input.adjustmentRule)) {
    problems.push({ code: "adjustment_rule" });
  }
  input.items.forEach((item, itemIndex) => {
    if (!isObject(item) || !Array.isArray(item.assignedTo) || !item.assignedTo.every((key) => typeof key === "string")) {
      problems.push({ code: "item_malformed", itemIndex });
    } else if (!isMoney(item.price)) problems.push({ code: "item_price", itemIndex });
  });
  const typed = input.typedTotal;
  if (typeof typed === "number" && typed <= 0) problems.push({ code: "total_not_positive", amount: typed });
  else if (typed !== null && !isMoney(typed)) problems.push({ code: "typed_total" });
  return problems;
}

/** Nothing typed yet is fine here; what was typed must be a percent or money. */
function isPercentEntry(entry: PercentEntry): boolean {
  if (!isObject(entry)) return false;
  if (entry.mode === "amount") return entry.amount === "" || isMoney(entry.amount);
  if (entry.mode !== "percent") return false;
  return entry.percent === "" || (typeof entry.percent === "number" && entry.percent >= 0 && entry.percent <= 100);
}

/** What stops the split: the people, their percents and the Owner. */
function peopleProblems(input: ChargesInput): ChargesProblem[] {
  const problems: ChargesProblem[] = [];
  input.participants.forEach((person, participantIndex) => {
    if (!isObject(person) || typeof person.key !== "string" || person.key === "") {
      problems.push({ code: "participant_malformed", participantIndex });
    } else if (input.splitType === "percentage" && person.percent !== undefined && !isPercentEntry(person.percent)) {
      problems.push({ code: "participant_percent", participantKey: person.key });
    }
  });
  if (problems.length > 0) return problems;

  const keys = input.participants.map((p) => p.key);
  if (keys.length === 0) return [{ code: "no_participants" }];
  const twice = keys.find((key, index) => keys.indexOf(key) !== index);
  if (twice !== undefined) problems.push({ code: "duplicate_participant", participantKey: twice });
  const needsOwner = input.splitType === "personal" || input.wholeBaht;
  if (needsOwner && !keys.includes(input.ownerKey)) problems.push({ code: "owner_not_on_bill" });
  return problems;
}

/** Steps 1 to 6 of the spec: what each line adds, and the Bill total, in satang. */
function workOutLines(input: ChargesInput): { itemsTotal: number; billTotal: number; overItems: number; lines: Line[] } {
  const itemsTotal = addSatang(...input.items.map((item) => toSatang(item.price)));
  const lines: Line[] = input.lines.map((line) => ({
    kind: line.kind,
    name: line.name,
    value: typedValue(line.value),
    unit: line.unit,
    rule: line.rule ?? defaultRule(line.kind),
    signed: 0,
  }));
  const amountOf = (line: Line, base: number) =>
    line.unit === "percent" ? percentPartOfSatang(base, line.value) : toSatang(line.value);
  const ofKind = (kind: ChargeKind) => lines.filter((line) => line.kind === kind);
  const sumOf = (kind: ChargeKind) => addSatang(...ofKind(kind).map((line) => line.signed));

  for (const line of ofKind("food_discount")) line.signed = subtractSatang(0, amountOf(line, itemsTotal));
  const food = addSatang(itemsTotal, sumOf("food_discount"));
  // Discounts over the items end as a problem; a percent of what is below zero is nothing.
  const base = food > 0 ? food : 0;
  for (const line of ofKind("service_charge")) line.signed = amountOf(line, base);
  const taxed = addSatang(base, sumOf("service_charge"));
  for (const line of ofKind("vat")) line.signed = amountOf(line, taxed);
  for (const line of ofKind("fee")) line.signed = amountOf(line, 0);

  let feesLeft = sumOf("fee");
  for (const line of ofKind("fee_discount")) {
    const taken = capSatang(amountOf(line, 0), feesLeft);
    line.signed = subtractSatang(0, taken);
    feesLeft = subtractSatang(feesLeft, taken);
  }

  const computed = addSatang(itemsTotal, ...lines.map((line) => line.signed));
  const billTotal = input.typedTotal === null ? computed : toSatang(input.typedTotal);
  if (billTotal !== computed) {
    const signed = subtractSatang(billTotal, computed);
    lines.push({
      kind: "adjustment",
      name: ADJUSTMENT_NAME,
      value: fromSatang(signed),
      unit: "baht",
      rule: input.adjustmentRule ?? defaultRule("adjustment"),
      signed,
    });
  }
  return { itemsTotal, billTotal, overItems: subtractSatang(base, food), lines };
}

/**
 * Every line over the people as a whole, in satang: one row per line, one signed
 * amount per person. `start` is what each person holds before the lines. The
 * lines that raise it go first; then each line that lowers it takes from nobody
 * more than they hold, so rounding alone never leaves a person below zero.
 */
function splitLines(args: {
  lines: Line[];
  weightsOf: (line: Line) => number[];
  start: number[];
  lowers: (line: Line) => boolean;
  /** A person who really owes less than nothing: their part is not held back, so it is reported. */
  isShort: (index: number) => boolean;
}): number[][] {
  const { lines, weightsOf, lowers } = args;
  const rows = lines.map((): number[] => []);
  let held = args.start;
  // An equal line can move a satang to anybody, a line in proportion only to
  // people with items, so those in proportion choose first.
  const places = lines.map((line, place) => ({ line, place }));
  const lowering = places.filter(({ line }) => lowers(line));
  const ordered = [
    ...places.filter(({ line }) => !lowers(line)),
    ...lowering.filter(({ line }) => line.rule !== "equally"),
    ...lowering.filter(({ line }) => line.rule === "equally"),
  ];
  for (const { line, place } of ordered) {
    const caps = held.map((amount, index) => (lowers(line) && !args.isShort(index) ? amount : Infinity));
    const parts = splitWithinCaps(absSatang(line.signed), weightsOf(line), caps);
    held = held.map((amount, index) =>
      lowers(line) ? subtractSatang(amount, parts[index]) : addSatang(amount, parts[index]),
    );
    rows[place] = parts.map((part) => (line.signed < 0 ? subtractSatang(0, part) : part));
  }
  return rows;
}

/**
 * An amount in satang over each person's items, by item: the Items total gives
 * the items themselves, a typed Bill total gives today's Shares. An item nobody
 * on the bill was picked for is the Owner's, with its part of the difference.
 */
function splitOverItems(input: ChargesInput, total: number): number[] {
  const keys = input.participants.map((p) => p.key);
  const { shares } = splitByItems({
    total: fromSatang(total),
    items: input.items.map((item) => {
      const picked = item.assignedTo.filter((key) => keys.includes(key));
      return { price: item.price, assignedKeys: picked.length > 0 ? picked : [input.ownerKey] };
    }),
    participantKeys: keys,
    ownerKey: input.ownerKey,
  });
  return keys.map((key) => toSatang(shares[key]));
}

type PercentSplit = {
  problem?: ChargesProblem;
  /** What every line is split by. */
  weights: number[];
  /** Each person's items; null = whatever their Share leaves after the lines. */
  items: number[] | null;
  /** Each person's Share of the Bill total as the create form works it out today. */
  shares: number[];
};

/**
 * A percent bill. When the typed percents make exactly 100 (or nobody typed
 * any), the items and every line follow them. Otherwise, a person typed in baht
 * or percents a rounding away from 100, today's Shares of the Bill total are
 * kept to the satang: the lines follow those Shares and the items are the rest.
 */
function percentSplit(participants: ChargeParticipant[], itemsTotal: number, billTotal: number): PercentSplit {
  const entries = participants.map((p) => ({
    key: p.key,
    ...(p.percent ?? NOTHING_TYPED),
  }));
  const inSatang = (result: ReturnType<typeof percentShares>) => result.rows.map((row) => toSatang(row.amount));

  const ofBill = percentShares(fromSatang(billTotal), entries);
  const shares = inSatang(ofBill);
  if (ofBill.missing) return { problem: { code: "percent_missing" }, weights: [], items: null, shares };
  if (ofBill.gap !== 0) {
    return { problem: { code: "percent_gap", amount: ofBill.gap }, weights: [], items: null, shares };
  }

  const nobodyTyped = !entries.some((entry) => hasValue(entry));
  // Hundredths of a percent, as whole numbers: 33.33% is 3333.
  const percents = entries.map((e) => (e.mode === "amount" ? 0 : toSatang(Number(e.percent))));
  const makes100 = entries.every((e) => e.mode === "percent") && addSatang(...percents) === toSatang(100);
  if (nobodyTyped || makes100) {
    const ofItems = percentShares(fromSatang(itemsTotal), entries);
    if (ofItems.gap === 0) return { weights: nobodyTyped ? entries.map(() => 1) : percents, items: inSatang(ofItems), shares };
  }
  return { weights: shares, items: null, shares };
}

/** The lines and totals of a result, in baht. */
function amountsInBaht(itemsTotal: number, billTotal: number, lines: Line[], byItem: boolean): ChargeAmounts {
  return {
    itemsTotal: fromSatang(itemsTotal),
    billTotal: fromSatang(billTotal),
    lines: lines.map(({ kind, name, value, unit, rule, signed }) => ({
      kind,
      name,
      value,
      unit,
      rule: byItem ? rule : null,
      amount: fromSatang(kind === "adjustment" ? signed : absSatang(signed)),
      signedAmount: fromSatang(signed),
    })),
  };
}

export function calculateCharges(input: ChargesInput): ChargesResult {
  const malformed = malformedField(input);
  if (malformed) return { ok: false, problems: [malformed] };
  const refused = amountProblems(input);
  const refusedPeople = peopleProblems(input);
  if (refused.length > 0) return { ok: false, problems: [...refused, ...refusedPeople] };

  const byItem = input.splitType === "personal";
  const { itemsTotal, billTotal, overItems, lines } = workOutLines(input);
  const amounts = amountsInBaht(itemsTotal, billTotal, lines, byItem);
  const refuse = (...problems: ChargesProblem[]): ChargesResult => ({ ok: false, problems, ...amounts });

  if (refusedPeople.length > 0) return refuse(...refusedPeople);
  if (billTotal <= 0) return refuse({ code: "total_not_positive", amount: fromSatang(billTotal) });
  if (overItems > 0) return refuse({ code: "food_discount_over_items", amount: fromSatang(overItems) });
  if (itemsTotal > MAX_SATANG || billTotal > MAX_SATANG) return refuse({ code: "amount_too_large" });

  const keys = input.participants.map((p) => p.key);
  const ownerIndex = keys.indexOf(input.ownerKey);
  const everyone = keys.map(() => 1);

  let items: number[] | null;
  let weights: number[];
  // Today's Shares: the Bill total split without looking at the lines.
  let today: number[];
  if (byItem) {
    items = splitOverItems(input, itemsTotal);
    // With no priced item, a line in proportion is the Owner's, as the difference is today.
    weights = itemsTotal > 0 ? items : keys.map((_, index) => (index === ownerIndex ? 1 : 0));
    today = splitOverItems(input, billTotal);
  } else if (input.splitType === "percentage") {
    const split = percentSplit(input.participants, itemsTotal, billTotal);
    if (split.problem) return refuse(split.problem);
    ({ items, weights, shares: today } = split);
  } else {
    items = splitEqually(fromSatang(itemsTotal), keys.length).map(toSatang);
    weights = everyone;
    today = splitEqually(fromSatang(billTotal), keys.length).map(toSatang);
  }

  // Equal and percent bills have one rule for every line: their weights.
  const weightsOf = (line: Line) => (byItem && line.rule === "equally" ? everyone : weights);
  const isShort = (index: number) => {
    if (!byItem || !items) return false;
    const parts = lines.map((line) => proRataSatang(line.signed, weightsOf(line)[index], weightsOf(line)));
    // Less than a satang below zero is rounding, not a debt.
    return addSatang(items[index], ...parts) <= -1;
  };

  // A typed total on a bill sent without lines keeps today's Shares, and its
  // adjustment is what they hold beyond the items, unless its rule was switched.
  const keepsToday = input.lines.length === 0 && !(byItem && input.adjustmentRule === "equally");
  const known = items;
  let perLine: number[][];
  if (known && keepsToday) {
    perLine = lines.map(() => known.map((amount, index) => subtractSatang(today[index], amount)));
  } else if (known) {
    perLine = splitLines({ lines, weightsOf, start: known, lowers: (line) => line.signed < 0, isShort });
  } else {
    // The Shares are fixed and the items are what the lines leave of them, so
    // here a charge lowers what is left and a discount raises it.
    perLine = splitLines({ lines, weightsOf, start: today, lowers: (line) => line.signed > 0, isShort });
  }

  const people = keys.map((key, index) => {
    const parts = perLine.map((line) => line[index]);
    const ownItems = known ? known[index] : subtractSatang(today[index], addSatang(...parts));
    return { key, items: ownItems, parts, share: addSatang(ownItems, ...parts) };
  });

  const below = people.filter((person) => person.share < 0);
  if (below.length > 0) {
    return refuse(
      ...below.map((person) => ({
        code: "negative_share" as const,
        participantKey: person.key,
        amount: fromSatang(person.share),
      })),
    );
  }

  const others = people.map((person, index) => (index === ownerIndex ? 0 : nearestBahtSatang(person.share)));
  const ownerShare = subtractSatang(billTotal, addSatang(...others));
  if (input.wholeBaht && ownerShare < 0) {
    return refuse({ code: "rounding_negative_owner", participantKey: input.ownerKey, amount: fromSatang(ownerShare) });
  }

  return {
    ok: true,
    ...amounts,
    participants: people.map((person, index) => {
      const parts = { key: person.key, items: fromSatang(person.items), lines: person.parts.map(fromSatang) };
      if (!input.wholeBaht) return { ...parts, share: fromSatang(person.share) };
      const share = index === ownerIndex ? ownerShare : others[index];
      return { ...parts, rounding: fromSatang(subtractSatang(share, person.share)), share: fromSatang(share) };
    }),
  };
}
