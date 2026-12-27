// Turning what a create page sends into the items and participants of a bill.
// The three routes that write a draft (create, save, publish) share this, so
// they clean the same input the same way.

import mongoose from "mongoose";
import { idOf } from "@/lib/billAccess";
import { isParticipantPaid } from "@/lib/billStatus";
import { MAX_ITEMS, MAX_PARTICIPANTS } from "@/lib/billParticipants";
import { DELETED_USER_NAME } from "@/lib/deletedUser";
import { splitEqually, toSatang } from "@/lib/money";
import { isObjectIdString, ownCloudinaryUrl } from "@/lib/validation";

export type ParticipantKind = "user" | "guest_placeholder" | "guest";
export type ItemSplitMode = "equal" | "single" | "shared";

/** A draft with no activity is removed after this long. */
export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;

export type DraftItemBody = {
  items?: unknown;
  qty?: unknown;
  unit_price?: unknown;
  price?: unknown;
  line_total?: unknown;
  splitMode?: unknown;
  assignedParticipantKeys?: unknown;
};

export type DraftParticipantBody = {
  participantId?: unknown;
  kind?: unknown;
  userId?: unknown;
  guestId?: unknown;
  name?: unknown;
  amount?: unknown;
  parts?: unknown;
};

export type SlipInfoValue = {
  imageUrl?: string;
  publicId?: string;
  provider?: string;
  reference?: string;
  checkedAt?: Date;
  verified?: boolean;
};

/** A participant row already stored on the bill. */
export type StoredParticipant = {
  _id?: unknown;
  kind?: unknown;
  userId?: unknown;
  guestId?: unknown;
  name?: unknown;
  amount?: unknown;
  paymentStatus?: unknown;
  slipInfo?: SlipInfoValue;
  paidAt?: Date;
  joinedAt?: Date;
};

export type CleanParticipant = {
  _id: mongoose.Types.ObjectId;
  kind: ParticipantKind;
  userId?: string;
  guestId?: mongoose.Types.ObjectId;
  name: string;
  amount: number;
  /** The parts of the Share as the page sent them, unchecked: settleBillMoney (lib/billCharges.ts) reads and removes them. */
  sentParts?: unknown;
  paymentStatus: "unpaid" | "paid";
  slipInfo?: SlipInfoValue;
  paidAt?: Date;
  joinedAt?: Date;
};

export type CleanItem = {
  items: string;
  qty: number;
  unitPrice: number;
  price: number;
  splitMode: ItemSplitMode;
  /** Keys as the page sent them: "user:<id>", "guest:<id>", "placeholder:<name>". */
  rawKeys: string[];
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Money from a request: two decimals, never negative, 0 for anything else. */
export function cleanMoney(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return 0;
  return round2(n);
}

/**
 * The receipt photo a page sends, as a bill's fields to set: empty when it sent
 * none, or an address that is not in our own store, so the stored photo stays.
 */
export function receiptPhoto(body: { receiptImageUrl?: unknown; receiptImagePublicId?: unknown }) {
  const receiptImageUrl = ownCloudinaryUrl(body.receiptImageUrl);
  if (!receiptImageUrl) return {};
  const id = body.receiptImagePublicId;
  return { receiptImageUrl, receiptImagePublicId: typeof id === "string" ? id.slice(0, 200) : undefined };
}

export const clampName = (value: unknown) => String(value ?? "").trim().slice(0, 80);

/**
 * An item's name. By item the create form puts the people before it ("[Ann] Rice"):
 * that tag is not counted, or a dish shared by people with long names loses its own.
 */
function clampItemName(value: unknown): string {
  const text = String(value ?? "").trim();
  const tag = /^\[.{0,300}?\] /.exec(text)?.[0] ?? "";
  return tag + clampName(text.slice(tag.length));
}

/** An item row's quantity (a whole number, at least 1) and unit price, as the create form sends them. */
export function cleanQtyAndUnitPrice(it: Pick<DraftItemBody, "qty" | "unit_price"> | undefined) {
  return { qty: Math.max(1, Math.trunc(Number(it?.qty) || 1)), unitPrice: cleanMoney(it?.unit_price) };
}

export function cleanItems(body: unknown): CleanItem[] {
  const rows = Array.isArray(body) ? (body as DraftItemBody[]).slice(0, MAX_ITEMS) : [];
  const out: CleanItem[] = [];

  for (const it of rows) {
    const name = clampItemName(it?.items);
    if (!name) continue;

    const { qty, unitPrice } = cleanQtyAndUnitPrice(it);
    const lineTotal = cleanMoney(it?.line_total);
    const price = lineTotal > 0 ? lineTotal : cleanMoney(it?.price) > 0 ? cleanMoney(it?.price) : round2(qty * unitPrice);

    const splitMode: ItemSplitMode =
      it?.splitMode === "single" || it?.splitMode === "shared" ? it.splitMode : "equal";

    const rawKeys = Array.isArray(it?.assignedParticipantKeys)
      ? (it.assignedParticipantKeys as unknown[]).filter((k): k is string => typeof k === "string")
      : [];

    out.push({ items: name, qty, unitPrice, price, splitMode, rawKeys });
  }

  return out;
}

export function itemsTotal(items: Array<{ price: number }>): number {
  return round2(items.reduce((sum, it) => sum + it.price, 0));
}

function copySlip(slip?: SlipInfoValue): SlipInfoValue | undefined {
  if (!slip) return undefined;
  return {
    imageUrl: slip.imageUrl,
    publicId: slip.publicId,
    provider: slip.provider,
    reference: slip.reference,
    checkedAt: slip.checkedAt,
    verified: slip.verified,
  };
}

function objectIdOf(value: unknown): mongoose.Types.ObjectId {
  const text = idOf(value);
  return isObjectIdString(text) ? new mongoose.Types.ObjectId(text) : new mongoose.Types.ObjectId();
}

/**
 * The participants a page sent, matched with the rows the bill already has so
 * a row keeps its id, its guest and its payment. The owner is always on the
 * bill, first when the page left them out. Returns null when there are more
 * people than a bill takes.
 */
export function mergeParticipants(args: {
  body: unknown;
  existing: StoredParticipant[];
  ownerId: string;
  ownerName: string;
  /** From keepDeletedName(existing): the accounts whose row keeps the deleted user's name. */
  keepsName?: Set<string>;
}): CleanParticipant[] | null {
  const { existing, ownerId } = args;
  const rows = Array.isArray(args.body) ? (args.body as DraftParticipantBody[]) : [];
  if (rows.length > MAX_PARTICIPANTS) return null;

  const findExisting = (input: {
    participantId: string;
    kind: unknown;
    userId: string;
    guestId: string;
    name: string;
  }): StoredParticipant | undefined => {
    if (input.participantId) {
      const byId = existing.find((p) => idOf(p._id) === input.participantId);
      if (byId) return byId;
    }
    if (input.kind === "user" && input.userId) {
      return existing.find((p) => p.kind === "user" && idOf(p.userId) === input.userId);
    }
    if (input.kind === "guest" && input.guestId) {
      const byGuest = existing.find((p) => p.kind === "guest" && idOf(p.guestId) === input.guestId);
      if (byGuest) return byGuest;
    }
    if ((input.kind === "guest_placeholder" || input.kind === "guest") && input.name) {
      const wanted = input.name.toLowerCase();
      return existing.find(
        (p) =>
          (p.kind === "guest_placeholder" || p.kind === "guest") &&
          clampName(p.name).toLowerCase() === wanted,
      );
    }
    return undefined;
  };

  const merged: CleanParticipant[] = [];
  const seenUsers = new Set<string>();
  const seenGuests = new Set<string>();
  const seenPlaceholders = new Set<string>();
  const usedRowIds = new Set<string>();

  const takeId = (old: StoredParticipant | undefined): mongoose.Types.ObjectId => {
    const oldId = idOf(old?._id);
    if (oldId && !usedRowIds.has(oldId)) {
      usedRowIds.add(oldId);
      return objectIdOf(oldId);
    }
    return new mongoose.Types.ObjectId();
  };

  for (const p of rows) {
    const kind = p?.kind;
    const participantId = isObjectIdString(p?.participantId) ? p.participantId : "";
    const userId = typeof p?.userId === "string" ? p.userId.trim() : "";
    const guestId = typeof p?.guestId === "string" ? p.guestId.trim() : "";
    const name = clampName(p?.name);
    const amount = cleanMoney(p?.amount);
    const sentParts = p?.parts;
    if (!name) continue;

    const old = findExisting({ participantId, kind, userId, guestId, name });

    if (kind === "user") {
      if (!isObjectIdString(userId) || seenUsers.has(userId)) continue;
      seenUsers.add(userId);
      const paid = userId === ownerId || isParticipantPaid(old?.paymentStatus);
      merged.push({
        _id: takeId(old),
        kind: "user",
        userId,
        name: args.keepsName?.has(userId) ? DELETED_USER_NAME : name,
        amount,
        sentParts,
        paymentStatus: paid ? "paid" : "unpaid",
        slipInfo: copySlip(old?.slipInfo),
        paidAt: old?.paidAt,
        joinedAt: old?.joinedAt,
      });
      continue;
    }

    // A slot a guest has already joined stays that guest, whatever the page
    // still calls it: the page may not have heard of the join yet.
    const joinedGuestId = old?.kind === "guest" ? idOf(old.guestId) : "";
    const effectiveGuestId = joinedGuestId || (kind === "guest" && isObjectIdString(guestId) ? guestId : "");

    if (effectiveGuestId) {
      if (seenGuests.has(effectiveGuestId)) continue;
      // A guest id the bill does not already hold is not accepted from a page.
      if (!joinedGuestId) continue;
      seenGuests.add(effectiveGuestId);
      merged.push({
        _id: takeId(old),
        kind: "guest",
        guestId: new mongoose.Types.ObjectId(effectiveGuestId),
        name: clampName(old?.name) || name,
        amount,
        sentParts,
        paymentStatus: isParticipantPaid(old?.paymentStatus) ? "paid" : "unpaid",
        slipInfo: copySlip(old?.slipInfo),
        paidAt: old?.paidAt,
        joinedAt: old?.joinedAt,
      });
      continue;
    }

    if (kind === "guest_placeholder") {
      const key = participantId || name.toLowerCase();
      if (seenPlaceholders.has(key)) continue;
      seenPlaceholders.add(key);
      merged.push({
        _id: takeId(old),
        kind: "guest_placeholder",
        name,
        amount,
        sentParts,
        paymentStatus: "unpaid",
        joinedAt: old?.joinedAt,
      });
    }
  }

  if (!merged.some((p) => p.kind === "user" && p.userId === ownerId)) {
    const oldOwner = existing.find((p) => p.kind === "user" && idOf(p.userId) === ownerId);
    merged.unshift({
      _id: takeId(oldOwner),
      kind: "user",
      userId: ownerId,
      name: clampName(args.ownerName) || "เจ้าของบิล",
      amount: 0,
      paymentStatus: "paid",
      slipInfo: copySlip(oldOwner?.slipInfo),
      paidAt: oldOwner?.paidAt,
      joinedAt: oldOwner?.joinedAt,
    });
  }

  return merged.length > MAX_PARTICIPANTS ? null : merged;
}

/** An equal split is worked out here, never taken from the page. */
export function applyEqualSplit<P extends { amount: number }>(participants: P[], total: number): P[] {
  const shares = splitEqually(total, participants.length);
  return participants.map((p, index) => ({ ...p, amount: shares[index] ?? 0 }));
}

/**
 * The payment status each row starts a published bill with: the owner paid the
 * shop, and a person whose share is 0 owes nothing, so both are paid.
 */
export function settleStatuses(participants: CleanParticipant[], ownerId: string): CleanParticipant[] {
  return participants.map((p) => {
    const isOwner = p.kind === "user" && p.userId === ownerId;
    const owesNothing = toSatang(p.amount) === 0;
    const paid = isOwner || owesNothing || p.paymentStatus === "paid";
    return {
      ...p,
      paymentStatus: paid ? "paid" : "unpaid",
      paidAt: paid ? (p.paidAt ?? new Date()) : undefined,
    };
  });
}

/** The key a create page uses for a participant when it assigns an item. */
function keysOf(p: CleanParticipant): string[] {
  if (p.kind === "user") return [`user:${p.userId}`];
  const byName = `placeholder:${clampName(p.name).toLowerCase()}`;
  const guestId = idOf(p.guestId);
  return guestId ? [`guest:${guestId}`, byName] : [byName];
}

/** Items ready to store, each with the ids of the participants it belongs to. */
export function resolveItems(items: CleanItem[], participants: CleanParticipant[]) {
  const idByKey = new Map<string, string>();
  for (const p of participants) {
    for (const key of keysOf(p)) {
      if (!idByKey.has(key)) idByKey.set(key, String(p._id));
    }
    idByKey.set(`participant:${String(p._id)}`, String(p._id));
  }

  return items.map(({ rawKeys, ...item }) => ({
    ...item,
    assignedParticipantIds: Array.from(
      new Set(rawKeys.map((key) => idByKey.get(key)).filter((id): id is string => id !== undefined)),
    ),
  }));
}

/**
 * Of `ids`, those the bill does not already list. Only these are checked
 * with addableUserIds, so an account that is on the bill from before (an
 * Admin promoted later, say) never blocks its owner from saving.
 */
export function notYetOnBill(ids: string[], existing: StoredParticipant[]): string[] {
  const stored = new Set(existing.map((p) => idOf(p.userId)).filter(Boolean));
  return ids.filter((id) => !stored.has(id));
}

/** The registered accounts named on the bill, apart from the owner. */
export function otherUserIds(participants: CleanParticipant[], ownerId: string): string[] {
  return participants
    .filter((p) => p.kind === "user" && p.userId && p.userId !== ownerId)
    .map((p) => p.userId as string);
}
