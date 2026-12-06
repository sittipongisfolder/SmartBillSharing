// Checks on the people and shares of a bill, shared by every route that
// writes them (create, publish, edit), so none of them trusts the browser.

import mongoose from "mongoose";
import User from "@/models/user";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import { sharesMatchTotal, toSatang } from "@/lib/money";
import { isObjectIdString } from "@/lib/validation";

export type SplitType = "equal" | "percentage" | "personal";

export const SPLIT_TYPES: readonly SplitType[] = ["equal", "percentage", "personal"];

export function isSplitType(value: unknown): value is SplitType {
  return typeof value === "string" && (SPLIT_TYPES as readonly string[]).includes(value);
}

/** The largest bill the app takes: the money fields of every page stop here too. */
export const MAX_BILL_TOTAL = 999_999.99;
export const MAX_PARTICIPANTS = 50;
export const MAX_ITEMS = 200;

export type ShareProblem = { ok: true } | { ok: false; message: string };

/**
 * The shares of a published bill: every amount is money of zero or more, and
 * together they are the bill total, to the satang. An equal split is worked
 * out by the server itself and never reaches this check.
 */
export function checkShares(amounts: unknown[], total: number): ShareProblem {
  if (!(toSatang(total) > 0)) return { ok: false, message: "ยอดรวมต้องมากกว่า 0 บาท" };
  if (total > MAX_BILL_TOTAL) return { ok: false, message: "ยอดรวมสูงเกินกว่าที่ระบบรองรับ" };
  if (amounts.length === 0) return { ok: false, message: "ต้องมีผู้ร่วมบิลอย่างน้อย 1 คน" };
  if (!sharesMatchTotal(amounts, total)) {
    return {
      ok: false,
      message: "ยอดของแต่ละคนรวมกันไม่เท่ากับยอดรวมของบิล กรุณาตรวจยอดแล้วลองอีกครั้ง",
    };
  }
  return { ok: true };
}

/** Shown when a request names someone the owner may not add. */
export const NOT_ADDABLE_TEXT = "เพิ่มเข้าบิลได้เฉพาะเพื่อน หรือคนที่เคยอยู่ในบิลของคุณ ส่งคำขอเป็นเพื่อนก่อนแล้วลองใหม่";

/**
 * The people, out of `ids`, whom `ownerId` may put on a bill: the owner, their
 * friends, and anyone already on a bill the owner made. Adding someone sends
 * them a notification (on LINE too), so a stranger found by search is not
 * enough: they have to accept a friend request first. An Admin is left out
 * even when a friend or on an older bill.
 */
export async function addableUserIds(ownerId: string, ids: string[]): Promise<Set<string>> {
  const wanted = Array.from(new Set(ids.filter(isObjectIdString)));
  if (wanted.length === 0) return new Set();
  const owner = new mongoose.Types.ObjectId(ownerId);
  const wantedIds = wanted.map((id) => new mongoose.Types.ObjectId(id));

  const [accounts, relations, coParticipants] = await Promise.all([
    // An Admin is never addable; an account with no role field is a User.
    User.find({ _id: { $in: wantedIds }, role: { $ne: "admin" } }).select("_id").lean(),
    FriendRelation.find({
      status: "accepted",
      $or: [
        { requesterId: owner, addresseeId: { $in: wantedIds } },
        { addresseeId: owner, requesterId: { $in: wantedIds } },
      ],
    })
      .select("requesterId addresseeId")
      .lean(),
    Bill.distinct("participants.userId", { createdBy: owner, "participants.userId": { $in: wantedIds } }),
  ]);

  const exists = new Set(accounts.map((a) => String(a._id)));
  const allowed = new Set<string>([ownerId]);
  for (const r of relations) {
    allowed.add(String(r.requesterId) === ownerId ? String(r.addresseeId) : String(r.requesterId));
  }
  for (const id of coParticipants) allowed.add(String(id));

  return new Set(wanted.filter((id) => exists.has(id) && allowed.has(id)));
}
