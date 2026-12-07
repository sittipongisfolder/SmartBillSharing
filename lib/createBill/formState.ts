// The create-bill form's single state and the one reducer that changes it. The
// unsaved-changes guard (#14) and the sticky bar read from this same state, so
// they cannot drift from what the person sees.
import { createFormHasInput } from "@/lib/client/unsavedGuard";
import { isSelectableParticipant, type DraftDbParticipant } from "./draftRows";
import { applyDraftRows, nextGuestName, waitingGuests } from "./draft";
import { clampPercent, formatAmount, parseMoney } from "@/lib/money";
import { computeBill } from "./shares";
import { percentView } from "./percentRows";
import { validateBill } from "./validate";
import { typeTotal } from "./total";
import type { BillInput, ItemRow, Participant, PercentEntry, Problem, SplitType } from "./types";

export type FormState = Pick<
  BillInput,
  "splitType" | "title" | "description" | "items" | "participants" | "typedTotal" | "percent" | "ownerKey"
>;

export type FormAction =
  | { type: "setSplitType"; splitType: SplitType }
  | { type: "setTitle"; title: string }
  | { type: "setDescription"; description: string }
  | { type: "addItem"; id: string }
  | { type: "updateItem"; id: string; patch: Partial<Pick<ItemRow, "name" | "qty" | "price">> }
  | { type: "removeItem"; id: string }
  /** The person typed a total (0 = emptied it: follow the items again). */
  | { type: "typeTotal"; value: number }
  | { type: "useItemsTotal" }
  /** A percent was typed on a row (the text of the field; "" = emptied): that row now holds a percent. */
  | { type: "typePercent"; localId: string; text: string }
  /** A baht amount was typed on a row: that row now holds the amount. */
  | { type: "typeAmount"; localId: string; text: string }
  /** The row takes what is still to share on top of what it holds. */
  | { type: "fillRemainder"; localId: string }
  | { type: "addPerson"; person: Participant }
  | { type: "removePerson"; localId: string }
  /** An empty "Guest N" seat, to be filled by whoever opens the invite link. */
  | { type: "addGuest"; localId: string }
  /** The draft's rows from the server (ids, and Guests who joined). */
  | { type: "syncDraft"; rows: DraftDbParticipant[]; idsOnly?: boolean }
  /** The draft is gone: keep what was typed, drop what belonged to the draft. */
  | { type: "restartKeepingItems" }
  /** The signed-in owner became known: the first row is theirs. */
  | { type: "setOwner"; userId: string; name: string }
  /** A read of the receipt was accepted: its title (if the form has none) and its items replace the rows; the total follows them. */
  | { type: "applyRead"; title: string | null; items: ItemRow[] };

export function newItem(id: string): ItemRow {
  return { id, name: "", qty: "1", price: "", assignedTo: [] };
}

export function initialFormState(splitType: SplitType, ownerLocalId: string, firstItemId: string): FormState {
  return {
    splitType,
    title: "",
    description: "",
    items: [newItem(firstItemId)],
    participants: [{ localId: ownerLocalId, kind: "user", name: "" }],
    typedTotal: null,
    percent: {},
    ownerKey: ownerLocalId,
  };
}

export function formReducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case "setSplitType":
      // Only the way of splitting changes: everything typed stays.
      return { ...state, splitType: action.splitType };
    case "setTitle":
      return { ...state, title: action.title };
    case "setDescription":
      return { ...state, description: action.description };
    case "addItem":
      return { ...state, items: [...state.items, newItem(action.id)] };
    case "updateItem":
      return { ...state, items: state.items.map((row) => (row.id === action.id ? { ...row, ...action.patch } : row)) };
    case "removeItem":
      // One row always stays: the card is emptied instead.
      if (state.items.length <= 1) return { ...state, items: [newItem(state.items[0]?.id ?? action.id)] };
      return { ...state, items: state.items.filter((row) => row.id !== action.id) };
    case "typeTotal":
      return { ...state, typedTotal: typeTotal(action.value, state.items) };
    case "useItemsTotal":
      return { ...state, typedTotal: null };
    case "typePercent": {
      const entry: PercentEntry = { mode: "percent", percent: action.text === "" ? "" : clampPercent(parseMoney(action.text)), amount: "" };
      return { ...state, percent: { ...state.percent, [action.localId]: entry } };
    }
    case "typeAmount": {
      const entry: PercentEntry = { mode: "amount", percent: "", amount: action.text === "" ? "" : parseMoney(action.text) };
      return { ...state, percent: { ...state.percent, [action.localId]: entry } };
    }
    case "fillRemainder": {
      const fill = percentView(state).rows.find((row) => row.localId === action.localId)?.fill;
      if (!fill) return state;
      return { ...state, percent: { ...state.percent, [action.localId]: { mode: "amount", percent: "", amount: fill.amount } } };
    }
    case "addPerson":
      if (action.person.userId && state.participants.some((p) => p.kind === "user" && p.userId === action.person.userId)) {
        return state;
      }
      return { ...state, participants: [...state.participants, action.person] };
    case "removePerson":
      // The owner (first row) cannot be removed.
      if (state.participants[0]?.localId === action.localId) return state;
      return { ...state, participants: state.participants.filter((p) => p.localId !== action.localId) };
    case "addGuest":
      return {
        ...state,
        participants: [...state.participants, { localId: action.localId, kind: "guest_placeholder", name: nextGuestName(state.participants) }],
      };
    case "syncDraft": {
      const participants = applyDraftRows(state.participants, action.rows, { idsOnly: action.idsOnly });
      return participants === state.participants ? state : { ...state, participants };
    }
    case "restartKeepingItems":
      return {
        ...state,
        // Friends stay; a Guest, joined or not, goes back to an empty seat of the new draft.
        participants: state.participants.map((p): Participant => {
          const kept: Participant = { localId: p.localId, kind: p.kind, name: p.name };
          if (p.userId) kept.userId = p.userId;
          return p.kind === "guest" ? { ...kept, kind: "guest_placeholder" } : kept;
        }),
      };
    case "applyRead":
      return {
        ...state,
        title: state.title.trim() ? state.title : (action.title ?? state.title),
        items: action.items,
        // The total is the ticked items' (a total typed before is dropped, as on the old pages).
        typedTotal: null,
      };
    case "setOwner": {
      const [head, ...tail] = state.participants;
      const rest = tail.filter((p) => !(p.kind === "user" && p.userId === action.userId));
      return { ...state, participants: [{ ...head, kind: "user", userId: action.userId, name: action.name }, ...rest] };
    }
  }
}

/**
 * Whether the person typed anything beyond the owner row (what #14's guard
 * asks about), read from the form's one state.
 */
export function isDirty(state: FormState, extra: { hasReceipt?: boolean } = {}): boolean {
  return createFormHasInput({
    title: state.title,
    description: state.description,
    totalPrice: state.typedTotal ?? "",
    items: state.items.map((row) => ({ items: row.name, price: row.price })),
    participantCount: state.participants.length,
    hasImage: !!extra.hasReceipt,
  });
}

/** The split not yet drawn on this screen (item assignment arrives in #54: remove this refusal there). */
export const NOT_YET: Problem = {
  field: "split",
  message: "วิธีหารนี้ยังเปิดใช้ในหน้านี้ไม่ได้ เลือก “หารเท่ากัน” เพื่อบันทึก",
};

/** Top to bottom on the page: the summary and the scroll follow this order. */
const SCREEN_ORDER = ["title", "participants", "items", "total", "split", "percent", "shares"];

/**
 * Every problem that stops a save, in the order the fields sit on the screen.
 * Problems of rows this page does not draw yet (by item) give way to the one
 * refusal that has a place on the page.
 */
export function formProblems(state: FormState): Problem[] {
  const list = validateBill(state).filter((p) => state.splitType !== "personal" || (p.field !== "percent" && p.field !== "shares"));
  if (state.splitType === "personal") list.push(NOT_YET);
  const rank = (p: Problem) => {
    const i = SCREEN_ORDER.indexOf(p.field);
    return i === -1 ? SCREEN_ORDER.length : i;
  };
  return list.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}

export type StatusTone = "ok" | "wait" | "bad";

/** The one pill in the bottom bar. */
export function statusPill(state: FormState): { tone: StatusTone; text: string } {
  const computed = computeBill(state);
  const people = state.participants.filter(isSelectableParticipant).length;
  if (computed.total.total <= 0) return { tone: "wait", text: "ใส่รายการและราคาก่อน" };
  if (people < 2) return { tone: "wait", text: "เพิ่มเพื่อนก่อน" };
  const waiting = waitingGuests(state.participants);
  if (waiting > 0) return { tone: "wait", text: `รอ Guest ${waiting} เข้าร่วม` };
  if (state.splitType === "percentage") {
    const { gap } = percentView(state);
    if (gap > 0) return { tone: "wait", text: `ยังไม่ได้แบ่ง ${formatAmount(gap)} ฿` };
    if (gap < 0) return { tone: "bad", text: `แบ่งเกินยอดบิล ${formatAmount(-gap)} ฿` };
    if (computed.percentMissing) return { tone: "wait", text: "ใส่เปอร์เซ็นต์หรือจำนวนเงินให้ครบทุกคน" };
    return { tone: "ok", text: "แบ่งครบ 100%" };
  }
  return { tone: "ok", text: `หารครบ ${people} คน` };
}
