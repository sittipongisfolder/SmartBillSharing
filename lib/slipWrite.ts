// The slip check's writes: the record of which transfer paid whom
// (SlipReference), and the change of one person's row on the bill.

import { idOf } from "@/lib/billAccess";
import { computeBillStatus, isOwnerRow, paidAmountOf, type BillStatus } from "@/lib/billStatus";
import { isDuplicateKeyError } from "@/lib/validation";
import Bill from "@/models/bill";
import SlipReference from "@/models/slipReference";

// What the slip check writes. Older rows may still hold "pending", read as paid
// (lib/billStatus.ts isParticipantPaid).
export type ParticipantStatus = "unpaid" | "paid";
type IdLike = string | { toString(): string };

export type SlipInfoDb = {
  imageUrl: string;
  publicId: string;
  provider: "slipok";
  reference: string; // ใช้ transRef กันซ้ำ
  checkedAt: Date;
  verified: boolean;
  receiverMatched?: boolean;
};

export type ParticipantDoc = {
  userId?: IdLike;
  guestId?: IdLike;
  kind?: "user" | "guest_placeholder" | "guest";
  name?: string;
  amount: number;
  paidAmount?: number;
  paymentStatus: ParticipantStatus;
  slipInfo?: SlipInfoDb;
  paidAt?: Date;
};

/**
 * Records that this transfer paid this participant. False when the transfer
 * is already recorded for someone else: the unique index decides, so two
 * requests sent together cannot both win.
 */
export async function claimSlipReference(
  reference: string,
  billId: string,
  participantKey: string,
  /** What the id is of: a slip pays a Share of a bill or a Transfer of a trip. */
  target: "billId" | "tripId" = "billId",
): Promise<"new" | "already-mine" | false> {
  try {
    await SlipReference.create({ reference, [target]: billId, participantKey });
    return "new";
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    const existing = await SlipReference.findOne({ reference }).lean();
    const mine =
      !!existing && String(existing[target]) === String(billId) && existing.participantKey === participantKey;
    // "already-mine": the same slip sent twice for the same share (a double tap).
    // That request did not create the row, so it must never remove it.
    return mine ? "already-mine" : false;
  }
}

/**
 * True when this transfer is already recorded for this person's share: in
 * SlipReference, or on the row itself when it was sent before that collection
 * existed.
 */
export async function alreadySentForShare(reference: string, billId: string, participantKey: string, row: ParticipantDoc): Promise<boolean> {
  if (row.slipInfo?.reference === reference) return true;
  return (await SlipReference.exists({ reference, billId, participantKey })) !== null;
}

/**
 * Before a new slip replaces the one on the row: a slip that passed before the
 * SlipReference collection existed is known only from the row, and could pay
 * again once it is gone from there. While money is counted on the row, a slip on it that
 * did not pass is kept as used too if it could have paid this bill: it may be
 * what a hand "paid" stood for.
 */
async function keepOldReference(row: ParticipantDoc, billId: string, participantKey: string, newReference: string): Promise<void> {
  const old = row.slipInfo;
  if (!old?.reference || old.reference === newReference) return;
  if (!old.verified && !(old.receiverMatched && paidAmountOf(row) > 0)) return;
  try {
    await SlipReference.updateOne(
      { reference: old.reference },
      { $setOnInsert: { reference: old.reference, billId, participantKey } },
      { upsert: true },
    );
  } catch (error) {
    // Recorded by another request at the same moment: it is known, which is all this is for.
    if (!isDuplicateKeyError(error)) throw error;
  }
}

/** The transfer paid nothing after all: it may be sent again. */
export async function releaseSlipReference(reference: string, billId: string, participantKey: string, target: "billId" | "tripId" = "billId"): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await SlipReference.deleteOne({ reference, [target]: billId, participantKey });
      return;
    } catch {
      // Tried once more. No error object in the log: it can carry the query.
    }
  }
  console.error("Slip reference not released:", { reference, billId });
}

// Slips verified before the SlipReference collection existed live only on the
// bills themselves; this scan still finds those. New slips are guarded by the
// unique index in claimSlipReference below.
type DupHit = { billId: string; userId?: string; guestId?: string };

export async function findDuplicateSlipReference(
  reference: string,
): Promise<DupHit | null> {
  const doc = await Bill.findOne(
    {
      participants: {
        $elemMatch: { "slipInfo.reference": reference, "slipInfo.verified": true },
      },
    },
    { _id: 1, participants: 1 },
  ).lean();

  if (!doc) return null;

  const d = doc as unknown as {
    _id: unknown;
    participants?: Array<{
      userId?: unknown;
      guestId?: unknown;
      slipInfo?: { reference?: string; verified?: boolean };
    }>;
  };

  const hit = (d.participants ?? []).find(
    (p) =>
      (p.slipInfo?.reference ?? "") === reference && p.slipInfo?.verified === true,
  );

  return {
    billId: idOf(d._id),
    userId: hit?.userId ? idOf(hit.userId) : undefined,
    guestId: hit?.guestId ? idOf(hit.guestId) : undefined,
  };
}

type StoredBill = { tripId?: unknown; createdBy?: unknown; participants?: ParticipantDoc[]; billStatus?: BillStatus; __v?: number | null };

export type RowWrite =
  | { done: true; row: ParticipantDoc; billStatus: BillStatus; previousBillStatus?: BillStatus }
  /** Nothing was written. `row` is what is stored now; missing when the bill or the person is gone, or the bill went on a trip. */
  | { done: false; gone?: "bill" | "row" | "trip"; row?: ParticipantDoc };

/** How often a write starts over because the bill moved on under it. */
const WRITE_ATTEMPTS = 6;

/**
 * Changes one person's row on the bill as it is stored now, not as it was when
 * the check began: SlipOK takes seconds, and the owner can edit the bill
 * meanwhile. `change` gets the stored row and returns the new one, or null to
 * write nothing. The database writes it only if the bill, and the money on the
 * row, are still what `change` was given; otherwise it is worked out again.
 */
export async function writeRow(args: {
  billId: string;
  isTheirs: (row: ParticipantDoc) => boolean;
  participantKey: string;
  reference: string;
  change: (row: ParticipantDoc, ownersOwn: boolean) => ParticipantDoc | null;
}): Promise<RowWrite> {
  let last: ParticipantDoc | undefined;

  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const bill = (await Bill.findById(args.billId).lean()) as unknown as StoredBill | null;
    if (!bill) return { done: false, gone: "bill" };

    // It went on a trip while the slip was checked: it is not paid by itself any more.
    if (bill.tripId) return { done: false, gone: "trip" };

    const rows = bill.participants ?? [];
    const idx = rows.findIndex(args.isTheirs);
    if (idx === -1) return { done: false, gone: "row" };

    const row = rows[idx];
    last = row;
    const next = args.change(row, isOwnerRow(row, bill.createdBy));
    if (!next) return { done: false, row };

    await keepOldReference(row, args.billId, args.participantKey, args.reference);

    const billStatus = computeBillStatus(rows.map((p, i) => (i === idx ? next : p)), bill.createdBy);
    const at = `participants.${idx}`;
    const set: Record<string, unknown> = { billStatus };
    const unset: Record<string, ""> = {};
    for (const field of ["slipInfo", "paymentStatus", "paidAmount", "paidAt"] as const) {
      if (next[field] === undefined || next[field] === null) unset[`${at}.${field}`] = "";
      else set[`${at}.${field}`] = next[field];
    }

    // null matches a field that is not there, too.
    const written = await Bill.updateOne(
      {
        _id: args.billId,
        __v: bill.__v ?? null,
        [`${at}.amount`]: row.amount,
        [`${at}.paidAmount`]: row.paidAmount ?? null,
        [`${at}.paymentStatus`]: row.paymentStatus ?? null,
      },
      { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}), $inc: { __v: 1 } },
    );
    if (written.matchedCount === 1) {
      return { done: true, row: next, billStatus, previousBillStatus: bill.billStatus };
    }
  }

  return { done: false, row: last };
}

/** One person's row and the bill's status as stored now; null when the bill or the person is gone. */
export async function readRow(
  billId: string,
  isTheirs: (row: ParticipantDoc) => boolean,
): Promise<{ row: ParticipantDoc; billStatus?: BillStatus } | null> {
  const bill = (await Bill.findById(billId).lean()) as unknown as StoredBill | null;
  const row = bill?.participants?.find(isTheirs);
  return row ? { row, billStatus: bill?.billStatus } : null;
}
