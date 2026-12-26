// The bodies the create form sends: the draft (POST/PATCH /api/bills/draft) and
// the publish (POST /api/bills, PATCH /api/bills/{id}/publish). A bill with
// Charge lines or whole-baht rounding sends them and everyone's parts as
// computeBill shows them; any other bill is sent as before, field for field.
import { isSelectableParticipant } from "./draftRows";
import type { ChargeLine } from "@/lib/charges/types";
import { computeBill, pickedIds, type ShareRow } from "./shares";
import { lineTotal, quantity, unitPrice } from "./total";
import type { BillInput, ItemRow, Participant, SplitType } from "./types";

const SHARED = "__shared__";

type PlainItem = { items: string; qty: number; unit_price: number; price: number; line_total: number };
type ByItemFields = {
  ownerId: string;
  sharedWith: string[];
  splitMode: "single" | "shared" | "equal";
  assignedParticipantKeys: string[];
};
export type BodyItem = PlainItem | (PlainItem & ByItemFields);

export type BodyParticipant = {
  participantId?: string;
  kind: Participant["kind"];
  userId?: string;
  guestId?: string;
  name: string;
  amount: number;
  percent?: number;
  parts?: ShareRow["parts"];
};

/** A Charge line as the routes take it: `rule` on a by-item bill only. */
export type BodyChargeLine = Omit<ChargeLine, "signedAmount" | "rule"> & { rule?: ChargeLine["rule"] };

export type DraftBody = {
  title: string;
  totalPrice: number;
  splitType: SplitType;
  participants: BodyParticipant[];
  description: string;
  items: BodyItem[];
  /** Only on a bill with Charge lines or whole-baht rounding. */
  chargeLines?: BodyChargeLine[];
  /** Only when it is on. */
  wholeBaht?: true;
  receiptImageUrl?: string;
  receiptImagePublicId?: string;
};

export type PublishBody = DraftBody & { participant: BodyParticipant[] };

/** The key the server knows a person by in `assignedParticipantKeys`. */
function participantKey(p: Participant): string | null {
  if (p.kind === "user" && p.userId) return `user:${p.userId}`;
  if (p.kind === "guest" && p.guestId) return `guest:${p.guestId}`;
  if (p.kind === "guest_placeholder") return `placeholder:${p.name.toLowerCase()}`;
  return null;
}

function sharedNames(names: string[]): string {
  if (names.length === 0) return "Shared";
  if (names.length <= 3) return names.join(",");
  return `${names.slice(0, 3).join(",")}+${names.length - 3}`;
}

function plainItem(row: ItemRow): PlainItem {
  const total = lineTotal(row);
  return { items: row.name.trim(), qty: quantity(row.qty), unit_price: unitPrice(row.price), price: total, line_total: total };
}

function byItem(row: ItemRow, people: Participant[]): PlainItem & ByItemFields {
  const base = plainItem(row);
  const ids = pickedIds(row, people.map((p) => p.localId));
  const byId = (id: string) => people.find((p) => p.localId === id);

  const isShared = ids.length > 1;
  const owner = ids.length === 1 ? ids[0] : "";
  const tag = isShared
    ? `[Shared:${sharedNames(ids.map((id) => byId(id)?.name).filter(Boolean) as string[])}]`
    : owner
      ? `[${byId(owner)?.name || "Owner"}]`
      : "";

  const keys = ids
    .map((id) => byId(id))
    .map((p) => (p ? participantKey(p) : null))
    .filter((k): k is string => k !== null);

  return {
    ...base,
    items: `${tag} ${base.items}`.trim(),
    ownerId: isShared ? SHARED : owner,
    sharedWith: isShared ? ids : [],
    splitMode: isShared ? "shared" : owner ? "single" : "equal",
    assignedParticipantKeys: keys,
  };
}

function buildDraft(input: BillInput): DraftBody {
  const computed = computeBill(input);
  const people = input.participants.filter(isSelectableParticipant);

  const items = input.items
    .filter((row) => row.name.trim())
    .map((row) => (input.splitType === "personal" ? byItem(row, people) : plainItem(row)));

  const participants = computed.rows.map((row): BodyParticipant => {
    const p = row.participant;
    return {
      participantId: p.participantId,
      kind: p.kind,
      userId: p.userId,
      guestId: p.guestId,
      name: p.name.trim(),
      amount: row.amount,
      ...(input.splitType === "percentage" ? { percent: row.percent } : {}),
      ...(computed.charged && row.parts ? { parts: row.parts } : {}),
    };
  });

  return {
    title: input.title.trim(),
    totalPrice: computed.total.total,
    splitType: input.splitType,
    participants,
    description: input.description,
    items,
    ...(computed.charged
      ? { chargeLines: computed.lines.map(({ kind, name, value, unit, rule, amount }) => ({ kind, name, value, unit, ...(rule ? { rule } : {}), amount })) }
      : {}),
    ...(input.wholeBaht ? { wholeBaht: true } : {}),
    ...(input.receiptImageUrl ? { receiptImageUrl: input.receiptImageUrl } : {}),
    ...(input.receiptImagePublicId ? { receiptImagePublicId: input.receiptImagePublicId } : {}),
  };
}

/** The body that saves a draft (a Guest was invited). Not checked: a draft may be half done. */
export function buildDraftBody(input: BillInput): DraftBody {
  return buildDraft(input);
}

/** The body that opens the bill; send it only when `validateBill` finds no problem. */
export function buildPublishBody(input: BillInput): PublishBody {
  const draft = buildDraft(input);
  return { ...draft, participant: draft.participants };
}
