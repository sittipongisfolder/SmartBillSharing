// The create-bill form's single state and the one reducer that changes it. The
// unsaved-changes guard (#14) and the sticky bar read from this same state, so
// they cannot drift from what the person sees.
import { createFormHasInput } from "@/lib/client/unsavedGuard";
import { isSelectableParticipant, type DraftDbParticipant } from "./draftRows";
import { applyDraftRows, nextGuestName, waitingGuests } from "./draft";
import { clampPercent, formatAmount, parseMoney } from "@/lib/money";
import type { ChargeUnit, SplitRule } from "@/lib/charges/types";
import type { FormChargeProblem } from "./chargeProblem";
import { PRESETS, chargeText, linesAfterRead, withNewCharge, withPreset, type Preset } from "./charges";
import { computeBill, pickedIds } from "./shares";
import { percentView } from "./percentRows";
import { validateBill } from "./validate";
import { typeTotal } from "./total";
import type { BillInput, ChargeRow, ItemRow, Participant, PercentEntry, Problem, SplitType } from "./types";

export type FormState = Pick<
  BillInput,
  "splitType" | "title" | "description" | "items" | "participants" | "typedTotal" | "adjustmentRule" | "percent" | "ownerKey"
> & { lines: ChargeRow[]; wholeBaht: boolean };

export type FormAction =
  | { type: "setSplitType"; splitType: SplitType }
  | { type: "setTitle"; title: string }
  | { type: "setDescription"; description: string }
  | { type: "addItem"; id: string }
  | { type: "updateItem"; id: string; patch: Partial<Pick<ItemRow, "name" | "qty" | "price">> }
  | { type: "removeItem"; id: string }
  /** The person typed a total (0 = emptied it: follow the items again). */
  | { type: "typeTotal"; value: number }
  /** Back to the computed total: the items and the Charge lines. */
  | { type: "useItemsTotal" }
  /** A Charge line's card: not under a blank name or one that is there already, and no more than ten. */
  | { type: "addCharge"; id: string; charge: Omit<ChargeRow, "id"> }
  /** The lines of a preset that are not there yet, all or none; `ids`: one for each line it can add. */
  | { type: "addPreset"; preset: Preset["id"]; ids: string[] }
  /** The text of a line's field ("" = emptied: the card stays, the line does not count). */
  | { type: "typeCharge"; id: string; text: string }
  /** Percent or baht, where the kind takes both. */
  | { type: "setChargeUnit"; id: string; unit: ChargeUnit }
  | { type: "setChargeRule"; id: string; rule: SplitRule }
  | { type: "removeCharge"; id: string }
  | { type: "setAdjustmentRule"; rule: SplitRule }
  /** The switch that rounds every Share but the owner's to whole baht. */
  | { type: "setWholeBaht"; on: boolean }
  /** A percent was typed on a row (the text of the field; "" = emptied): that row now holds a percent. */
  | { type: "typePercent"; localId: string; text: string }
  /** A baht amount was typed on a row: that row now holds the amount. */
  | { type: "typeAmount"; localId: string; text: string }
  /** The row takes what is still to share on top of what it holds. */
  | { type: "fillRemainder"; localId: string }
  | { type: "addPerson"; person: Participant }
  | { type: "removePerson"; localId: string }
  /** The bill goes on a trip: the owner and these people are on it, and nobody else. */
  | { type: "onlyPeople"; people: Participant[] }
  /** By item: a tap on a person's chip on an item (on = picked, off = taken away). */
  | { type: "toggleAssign"; itemId: string; localId: string }
  /** By item: "ทุกคน", every person on the bill is on the item. */
  | { type: "assignAll"; itemId: string }
  /** By item: "ล้าง", nobody is on the item (it counts as the owner's). */
  | { type: "clearAssign"; itemId: string }
  /** An empty "Guest N" seat, to be filled by whoever opens the invite link. */
  | { type: "addGuest"; localId: string }
  /** The draft's rows from the server (ids, and Guests who joined). */
  | { type: "syncDraft"; rows: DraftDbParticipant[]; idsOnly?: boolean }
  /** The draft is gone: keep what was typed, drop what belonged to the draft. */
  | { type: "restartKeepingItems" }
  /** A saved draft was opened again: it is the form now. */
  | { type: "openDraft"; state: FormState }
  /** The signed-in owner became known: the first row is theirs. */
  | { type: "setOwner"; userId: string; name: string }
  /** A read of the receipt was accepted: its title (if the form has none) and its items replace the rows. With the receipt's charges or its total, those replace the lines and the total too; without, the total follows the items. */
  | { type: "applyRead"; title: string | null; items: ItemRow[]; lines?: ChargeRow[]; total?: number | null; hadCharges?: boolean };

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
    lines: [],
    typedTotal: null,
    wholeBaht: false,
    percent: {},
    ownerKey: ownerLocalId,
  };
}

/** Change the people on one item; an item that is not there changes nothing. */
function withAssignment(state: FormState, itemId: string, change: (picked: string[]) => string[]): FormState {
  if (!state.items.some((row) => row.id === itemId)) return state;
  return { ...state, items: state.items.map((row) => (row.id === itemId ? { ...row, assignedTo: change(row.assignedTo) } : row)) };
}

/** The same state when the lines are the same list. */
function withLines(state: FormState, lines: ChargeRow[]): FormState {
  return lines === state.lines ? state : { ...state, lines };
}

/** Change one Charge line's card; the others stay. */
function withCharge(state: FormState, id: string, change: (line: ChargeRow) => ChargeRow): FormState {
  return { ...state, lines: state.lines.map((line) => (line.id === id ? change(line) : line)) };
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
      return { ...state, typedTotal: typeTotal(action.value, state.items, computeBill({ ...state, typedTotal: null }).total.total) };
    case "useItemsTotal":
      return { ...state, typedTotal: null };
    case "addCharge":
      return withLines(state, withNewCharge(state.lines, action.charge, action.id));
    case "addPreset": {
      const preset = PRESETS.find((p) => p.id === action.preset);
      return preset ? withLines(state, withPreset(state.lines, preset, action.ids)) : state;
    }
    case "typeCharge":
      return withCharge(state, action.id, (line) => ({ ...line, value: chargeText(line.unit, action.text, line.value) }));
    case "setChargeUnit":
      // The number stays; one that is no percent is dropped rather than turned into another.
      return withCharge(state, action.id, (line) => ({ ...line, unit: action.unit, value: chargeText(action.unit, line.value, "") }));
    case "setChargeRule":
      return withCharge(state, action.id, (line) => ({ ...line, rule: action.rule }));
    case "removeCharge":
      return { ...state, lines: state.lines.filter((line) => line.id !== action.id) };
    case "setAdjustmentRule":
      return { ...state, adjustmentRule: action.rule };
    case "setWholeBaht":
      return { ...state, wholeBaht: action.on };
    case "openDraft":
      return action.state;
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
      // Their chips go from every item with them: nothing may point at a person who is not on the bill.
      return {
        ...state,
        participants: state.participants.filter((p) => p.localId !== action.localId),
        items: state.items.map((row) => (row.assignedTo.includes(action.localId) ? { ...row, assignedTo: row.assignedTo.filter((id) => id !== action.localId) } : row)),
      };
    case "onlyPeople": {
      const [owner, ...others] = state.participants;
      const kept = others.filter((p) => p.kind === "user" && action.people.some((q) => q.userId === p.userId));
      const added = action.people.filter((q) => !kept.some((p) => p.userId === q.userId));
      const participants = [owner, ...kept, ...added];
      const here = new Set(participants.map((p) => p.localId));
      return { ...state, participants, items: state.items.map((row) => ({ ...row, assignedTo: row.assignedTo.filter((id) => here.has(id)) })) };
    }
    case "toggleAssign": {
      const known = state.participants.filter(isSelectableParticipant).map((p) => p.localId);
      if (!known.includes(action.localId)) return state;
      return withAssignment(state, action.itemId, (picked) =>
        picked.includes(action.localId) ? picked.filter((id) => id !== action.localId) : [...picked, action.localId],
      );
    }
    case "assignAll":
      return withAssignment(state, action.itemId, () => state.participants.filter(isSelectableParticipant).map((p) => p.localId));
    case "clearAssign":
      return withAssignment(state, action.itemId, () => []);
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
    case "applyRead": {
      const people = state.participants.filter(isSelectableParticipant);
      const total = action.total ?? null;
      const read: FormState = {
        ...state,
        title: state.title.trim() ? state.title : (action.title ?? state.title),
        // A read replaces every row, assignments included; a pick for someone not on the bill is dropped.
        items: action.items.map((row) => ({ ...row, assignedTo: pickedIds(row, people.map((p) => p.localId)) })),
        lines: linesAfterRead(action.lines ?? [], total, state.lines, action.hadCharges),
        // A total typed before is dropped, as on the old pages.
        typedTotal: null,
      };
      return total === null ? read : { ...read, typedTotal: typeTotal(total, read.items, computeBill(read).total.total) };
    }
    case "setOwner": {
      const [head, ...tail] = state.participants;
      const dropped = tail.filter((p) => p.kind === "user" && p.userId === action.userId).map((p) => p.localId);
      const rest = tail.filter((p) => !dropped.includes(p.localId));
      return {
        ...state,
        participants: [{ ...head, kind: "user", userId: action.userId, name: action.name }, ...rest],
        // A friend who becomes the owner leaves the list: their chips go too, as with removePerson.
        items: dropped.length ? state.items.map((row) => ({ ...row, assignedTo: row.assignedTo.filter((id) => !dropped.includes(id)) })) : state.items,
      };
    }
  }
}

/**
 * Whether the person typed anything beyond the owner row (what #14's guard
 * asks about), read from the form's one state.
 */
export function isDirty(state: FormState, extra: { hasReceipt?: boolean } = {}): boolean {
  return state.lines.length > 0 || createFormHasInput({
    title: state.title,
    description: state.description,
    totalPrice: state.typedTotal ?? "",
    items: state.items.map((row) => ({ items: row.name, price: row.price })),
    participantCount: state.participants.length,
    hasImage: !!extra.hasReceipt,
  });
}

/** Top to bottom on the page: the summary and the scroll follow this order. */
const SCREEN_ORDER = ["title", "participants", "items", "charges", "total", "wholeBaht", "split", "percent", "shares"];

/** Every problem that stops a save, in the order the fields sit on the screen. */
export function formProblems(state: FormState): Problem[] {
  const list = validateBill(state);
  const rank = (p: Problem) => {
    const i = SCREEN_ORDER.indexOf(p.field);
    return i === -1 ? SCREEN_ORDER.length : i;
  };
  return list.map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
}

export type StatusTone = "ok" | "wait" | "bad";

/** What the pill says of a problem of the lines; any other one is a discount's. */
const PROBLEM_PILLS: Partial<Record<FormChargeProblem["code"], string>> = {
  amount_too_large: "ยอดรวมสูงเกินไป",
  rounding_negative_owner: "ปัดเศษไม่ได้",
};

/** The one pill in the bottom bar. */
export function statusPill(state: FormState): { tone: StatusTone; text: string } {
  const computed = computeBill(state);
  const people = state.participants.filter(isSelectableParticipant).length;
  if (computed.chargeProblem) return { tone: "bad", text: PROBLEM_PILLS[computed.chargeProblem.code] ?? "ส่วนลดมากเกินไป" };
  if (!(computed.total.total > 0 && computed.total.itemsSum > 0)) return { tone: "wait", text: "ใส่รายการและราคาก่อน" };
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
  if (state.splitType === "personal") {
    const { count } = computed.unassigned;
    // Saving stays allowed: an item nobody was picked for counts as the owner's.
    return count > 0 ? { tone: "wait", text: `${count} รายการยังไม่ได้เลือกคน` } : { tone: "ok", text: "ทุกรายการมีเจ้าของ" };
  }
  return { tone: "ok", text: `หารครบ ${people} คน` };
}
