// Shapes of the Charge line calculation (spec #86). Pure data: no React, no
// Next, no Mongoose. Amounts are baht with two decimals, as in the rest of the app.
import type { PercentEntry, SplitType } from "@/lib/createBill/types";

export type SplitRule = "in_proportion" | "equally";

export type ChargeUnit = "percent" | "baht";

/** The kinds the Owner adds. An adjustment is never added: a typed Bill total makes it. */
export type ChargeInputKind = "service_charge" | "vat" | "fee" | "food_discount" | "fee_discount";

export type ChargeKind = ChargeInputKind | "adjustment";

export type ChargeLineInput = {
  kind: ChargeInputKind;
  name: string;
  /** As typed: "10", "10.00" and 10 are the same value. A discount is typed without a minus sign. */
  value: string | number;
  unit: ChargeUnit;
  /** By-item bills only: the Owner's choice; left out = the default of the kind. */
  rule?: SplitRule;
};

export type ChargeItem = {
  /** The item's line total (quantity times unit price). */
  price: number;
  /** Keys of the Participants it is for (by item only); nobody = the Owner's. */
  assignedTo: string[];
};

export type ChargeParticipant = {
  key: string;
  /** Percent bills only: what was typed for this person, a percent or an amount in baht. */
  percent?: PercentEntry;
};

export type ChargesInput = {
  splitType: SplitType;
  items: ChargeItem[];
  lines: ChargeLineInput[];
  /** The Bill total typed over the computed one; null = follow the computed one. */
  typedTotal: number | null;
  /** By-item bills only: the Split rule of the adjustment; left out = in proportion. */
  adjustmentRule?: SplitRule;
  /** Everyone on the bill, in the bill's order: spare satang go to the first ones. */
  participants: ChargeParticipant[];
  ownerKey: string;
  /** Round every Share but the Owner's to the nearest baht. */
  wholeBaht: boolean;
};

export type ChargeLine = {
  kind: ChargeKind;
  name: string;
  /** The typed value as a number; for an adjustment, its amount. */
  value: number;
  unit: ChargeUnit;
  /** null on an equal and on a percent bill, which have no choice to store. */
  rule: SplitRule | null;
  /** What the line comes to, as a receipt prints it: a discount is positive, only an adjustment can be negative. */
  amount: number;
  /** What the line adds to the Bill total: a discount is negative. The per-person amounts sum to this. */
  signedAmount: number;
};

export type ShareParts = {
  key: string;
  items: number;
  /** One signed amount per line, in the order of the result's `lines`. */
  lines: number[];
  /** Present only with whole-baht rounding on (0 when nothing was rounded). */
  rounding?: number;
  /** The sum of the parts above. */
  share: number;
};

export type ChargesProblem =
  /** A field of the wrong shape, as a request body could hold; nothing else is checked then. */
  | { code: "malformed"; field: "input" | "splitType" | "items" | "lines" | "participants" | "wholeBaht" }
  /** Not a line, or one without a name. */
  | { code: "line_malformed"; lineIndex: number }
  /** Not an item, or one without the list of people it is for. */
  | { code: "item_malformed"; itemIndex: number }
  | { code: "participant_malformed"; participantIndex: number }
  /** More than MAX_CHARGE_LINES lines. */
  | { code: "too_many_lines" }
  /** A line that breaks a limit; `lineIndex` is its place in the input. */
  | {
      code: "line_kind" | "line_name_too_long" | "line_unit" | "line_percent" | "line_baht" | "line_rule";
      lineIndex: number;
    }
  | { code: "adjustment_rule" }
  | { code: "item_price"; itemIndex: number }
  | { code: "no_participants" }
  | { code: "duplicate_participant"; participantKey: string }
  /** By item and with whole-baht rounding, the Owner must be on the bill. */
  | { code: "owner_not_on_bill" }
  | { code: "typed_total" }
  | { code: "amount_too_large" }
  /** The Bill total is zero or below. */
  | { code: "total_not_positive"; amount: number }
  /** The food discounts are more than the Items total, though fees keep the Bill total above zero. */
  | { code: "food_discount_over_items"; amount: number }
  /** Percent bills: a percent that is not a number from 0 to 100, or an amount that is not money. */
  | { code: "participant_percent"; participantKey: string }
  | { code: "percent_missing" }
  /** What is still to share out of the Bill total (positive) or over it (negative). */
  | { code: "percent_gap"; amount: number }
  /** A Share below zero, such as an equal discount larger than what the person had; in rare bills by one satang of rounding. */
  | { code: "negative_share"; participantKey: string; amount: number }
  /** Rounding the others up to whole baht takes the Owner's Share below zero. */
  | { code: "rounding_negative_owner"; participantKey: string; amount: number };

/** What the lines come to. It does not depend on who is on the bill or how it is split. */
export type ChargeAmounts = { itemsTotal: number; billTotal: number; lines: ChargeLine[] };

export type ChargesResult =
  | ({ ok: true; participants: ShareParts[] } & ChargeAmounts)
  /**
   * The amounts are there, all three, whenever the items, the lines and the typed
   * total were valid: the split failed, or the Bill total itself is the problem.
   */
  | ({ ok: false; problems: ChargesProblem[] } & (ChargeAmounts | { [K in keyof ChargeAmounts]?: undefined }));
