// A saved draft back as the form's state (spec #86, story 17). The server keeps
// what the bill is, not every key that was pressed: a card without a value and an
// item without a name were never sent, and a percent bill holds amounts only.
import type { BillPlace } from "@/lib/lunch/place";
import type { StoredChargeLine } from "@/lib/billCharges";
import { fromSatang, percentOfSatang, subtractSatang, toSatang, moneyInSatang } from "@/lib/money";
import { isDefaultDraftTitle } from "./draft";
import type { DraftDbParticipant } from "./draftRows";
import { newItem, type FormState } from "./formState";
import { computeBill } from "./shares";
import { itemsSum } from "./total";
import type { ItemRow, Participant, PercentEntry, SplitType } from "./types";

/** A draft as GET /api/bills/{id} answers it. */
export type SavedDraft = {
  _id: string;
  stage?: string;
  splitType: SplitType;
  title: string;
  description?: string;
  totalPrice: number;
  createdBy?: { _id?: string };
  items: Array<{ items: string; qty?: number; unitPrice?: number; price: number; splitMode?: string; assignedParticipantIds?: string[] }>;
  participants: DraftDbParticipant[];
  chargeLines?: StoredChargeLine[];
  wholeBaht?: boolean;
  receiptImageUrl?: string;
  receiptImagePublicId?: string;
  /** The shop a spin of "กินไหนดี" gave. */
  place?: BillPlace;
};

const text = (value: number) => (value > 0 ? String(value) : "");

/**
 * "[พลอย] ข้าวผัด" is ข้าวผัด: the form puts the tag before the name of an assigned
 * item, and will again. Drafts once cut the two together at 80 characters: where
 * nothing but the tag, or a piece of it, is left, the name is "".
 */
const withoutTag = (name: string) => name.replace(/^\[.*?(\] |\]?$)/, "");

/** The Share before whole-baht rounding: many percents round to the same baht, and only these tell which was typed. */
const beforeRounding = ({ amount = 0, parts }: DraftDbParticipant) => fromSatang(subtractSatang(toSatang(amount), moneyInSatang(parts?.rounding ?? 0)));

/**
 * The percents that give the stored Shares back; where none do, the Shares
 * themselves in baht. Shares that are all 0 tell nothing: every percent is then
 * left to be typed, as an equal split may not be what the Owner chose.
 */
function percentEntries(state: FormState, stored: number[]): FormState["percent"] {
  const total = computeBill(state).total.total;
  const entriesOf = (entry: (amount: number) => PercentEntry) => Object.fromEntries(state.participants.map((p, i) => [p.localId, entry(stored[i])]));
  const percentOf = (amount: number) => percentOfSatang(toSatang(amount), toSatang(total));
  const asPercent = (percent: number | ""): PercentEntry => ({ mode: "percent", percent, amount: "" });
  if (!stored.some((amount) => amount > 0)) return entriesOf(() => ({ ...asPercent(""), required: true }));
  const tries = [
    {},
    // Nothing for a person is a field left empty while something is still to share, else a typed 0.
    entriesOf((amount) => asPercent(percentOf(amount) || "")),
    entriesOf((amount) => asPercent(percentOf(amount))),
  ];
  const same = (percent: FormState["percent"]) => computeBill({ ...state, percent }).rows.every((row, i) => toSatang(row.amount) === toSatang(stored[i]));
  const complete = (percent: FormState["percent"]) => !computeBill({ ...state, percent }).percentMissing;
  const fitting = tries.filter(same);
  const inBaht = entriesOf((amount) => (amount > 0 ? { mode: "amount", percent: "", amount } : asPercent(0)));
  const half = fitting.find((percent) => !complete(percent) && computeBill({ ...state, percent }).percentGap !== 0);
  return half ?? fitting.find(complete) ?? inBaht;
}

export function stateFromDraft(bill: SavedDraft, newId: () => string): FormState {
  // The Owner's row is the first one, as the form saved it.
  const participants = bill.participants.map((p): Participant => ({
    localId: newId(),
    participantId: String(p._id ?? ""),
    kind: p.kind ?? "user",
    ...(p.userId ? { userId: p.userId } : {}),
    ...(p.guestId ? { guestId: p.guestId } : {}),
    name: p.name ?? "",
    ...(p.joinedAt ? { joinedAt: p.joinedAt } : {}),
  }));

  const items = bill.items.map((it, index): ItemRow => {
    const picked = (it.assignedParticipantIds ?? []).map(String);
    return {
      id: newId(),
      name: it.splitMode === "single" || it.splitMode === "shared" ? withoutTag(it.items) || `รายการที่ ${index + 1}` : it.items,
      qty: String(it.qty ?? 1),
      price: text(it.unitPrice ?? it.price),
      // In the stored order, the one they were tapped in: the spare satang go by it.
      assignedTo: picked.flatMap((id) => participants.find((p) => p.participantId === id)?.localId ?? []),
    };
  });

  const stored = bill.chargeLines ?? [];
  const adjustment = stored.find((line) => line.kind === "adjustment");
  // A bill without lines keeps no adjustment: its total says whether one was typed.
  const isTyped = adjustment !== undefined || (stored.length === 0 && bill.totalPrice > 0 && toSatang(bill.totalPrice) !== toSatang(itemsSum(items)));

  const state: FormState = {
    splitType: bill.splitType,
    title: isDefaultDraftTitle(bill.title) ? "" : bill.title,
    description: bill.description ?? "",
    items: items.length > 0 ? items : [newItem(newId())],
    participants,
    lines: stored.flatMap(({ kind, name, value, unit, rule }) =>
      kind === "adjustment" ? [] : [{ id: newId(), kind, name, value: String(value), unit, ...(rule ? { rule } : {}) }],
    ),
    typedTotal: isTyped ? bill.totalPrice : null,
    ...(adjustment?.rule === "equally" ? { adjustmentRule: adjustment.rule } : {}),
    wholeBaht: bill.wholeBaht === true,
    percent: {},
    ownerKey: participants[0]?.localId,
  };
  return bill.splitType === "percentage" ? { ...state, percent: percentEntries({ ...state, wholeBaht: false }, bill.participants.map(beforeRounding)) } : state;
}
