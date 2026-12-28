// Checks on the people and shares of a bill, shared by every route that
// writes them (create, publish, edit), so none of them trusts the browser.

import mongoose from "mongoose";
import User from "@/models/user";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import { idOf } from "@/lib/billAccess";
import { DELETED_USER_NAME } from "@/lib/deletedUser";
import { FINDABLE } from "@/lib/findableUser";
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
 * The account of a bill's owner, null once it is closed or deleted. A request
 * can be under way while its account is erased: see goneMeanwhile.
 */
export const openAccount = (id: string) =>
  User.findOne({ _id: id, deletedAt: null, disabledAt: null }).select("_id name").lean<{ _id: unknown; name?: string } | null>();

/** The answer when openAccount finds nothing. */
export const NO_ACCOUNT_TEXT = "ไม่พบบัญชีผู้ใช้";

/**
 * The people on a stored bill whose row must keep the deleted user's name. A
 * page opened before the erasure still holds the old name and would write it
 * back. Not everyone with that name on a bill: an erasure that was refused half
 * way leaves it on a living person, whose name can be typed again.
 *
 * Call it after the bill was read. An erasure closes the account and then raises
 * the version of all their bills: a bill read before that cannot be saved, and
 * after it the account is seen closed here.
 */
export async function keepDeletedName(stored: Array<{ userId?: unknown; name?: unknown }>): Promise<Set<string>> {
  const ids = stored.filter((p) => p.name === DELETED_USER_NAME && p.userId).map((p) => idOf(p.userId));
  if (ids.length === 0) return new Set();
  const gone = await User.find({ _id: { $in: ids }, $or: [{ deletedAt: { $ne: null } }, { disabledAt: { $ne: null } }] }).select("_id").lean();
  return new Set(gone.map((u) => String(u._id)));
}

/** Why a settled share cannot be opened again: a deleted account can neither pay nor be paid. */
export const DELETED_OWES_TEXT = "ทำไม่ได้ เพราะจะมียอดค้างของบัญชีที่ถูกลบไปแล้ว ซึ่งไม่มีใครจ่ายหรือรับได้";

/**
 * Whether an edit leaves money that nobody can settle: a person who owed
 * nothing (`dueBefore`) owes something now, and they or the bill's owner are
 * deleted. An account is deleted only once nothing is open
 * (lib/eraseAccount.ts), and it has to stay so.
 */
export async function reopensForDeleted(rows: Array<{ userId?: unknown; dueBefore: number; due: number }>, billOwner: unknown): Promise<boolean> {
  const reopened = rows.filter((p) => p.dueBefore === 0 && p.due > 0);
  return reopened.length > 0 && anyDeleted([...reopened.map((p) => idOf(p.userId)), idOf(billOwner)]);
}

/** Which of these accounts were deleted. */
export async function deletedAmong(ids: string[]): Promise<Set<string>> {
  const asked = [...new Set(ids.filter(isObjectIdString))];
  if (asked.length === 0) return new Set();
  const gone = await User.find({ _id: { $in: asked }, deletedAt: { $ne: null } }).select("_id").lean();
  return new Set(gone.map((u) => String(u._id)));
}

/** Whether one of these accounts was deleted. */
export async function anyDeleted(ids: string[]): Promise<boolean> {
  return Boolean(await User.exists({ _id: { $in: ids.filter(isObjectIdString) }, deletedAt: { $ne: null } }));
}

/**
 * What a route that makes a bill asks after storing it, as an account can be
 * erased (lib/eraseAccount.ts) between its checks and that moment: the answer to
 * give after taking the bill back, or null to go on. An erasure closes the
 * account first and looks for bills after that, so one of the two sees the
 * other. A check that fails is no reason to lose the bill, which is stored.
 */
export async function goneMeanwhile(ownerId: string, others: string[]): Promise<{ status: number; error: string } | null> {
  try {
    const open = await User.exists({ _id: ownerId, deletedAt: null, disabledAt: null });
    if (!open) return { status: 404, error: NO_ACCOUNT_TEXT };
    // Another person counts only once deleted: a suspended friend stays on a bill.
    if (await anyDeleted(others)) return { status: 400, error: NOT_ADDABLE_TEXT };
  } catch (err) {
    console.error("A new bill's accounts were not checked again:", err);
  }
  return null;
}

/** The accounts, out of `ids`, that are friends of this person and can be added to something now. */
export async function friendsAmong(userId: string, ids: string[]): Promise<Set<string>> {
  const wanted = Array.from(new Set(ids.filter(isObjectIdString)));
  const [accounts, relations] = await Promise.all([
    User.find({ _id: { $in: wanted }, ...FINDABLE }).select("_id").lean(),
    FriendRelation.find({
      status: "accepted",
      $or: [
        { requesterId: userId, addresseeId: { $in: wanted } },
        { addresseeId: userId, requesterId: { $in: wanted } },
      ],
    })
      .select("requesterId addresseeId")
      .lean(),
  ]);
  const friends = new Set(relations.map((r) => (String(r.requesterId) === userId ? String(r.addresseeId) : String(r.requesterId))));
  return new Set(accounts.map((a) => String(a._id)).filter((id) => friends.has(id)));
}

/**
 * The people, out of `ids`, whom `ownerId` may put on a bill: the owner, their
 * friends, and anyone already on a bill the owner made. Adding someone sends
 * them a notification (on LINE too), so a stranger found by search is not
 * enough: they have to accept a friend request first. An Admin or a deleted
 * user is left out even when a friend or on an older bill.
 */
export async function addableUserIds(ownerId: string, ids: string[]): Promise<Set<string>> {
  const wanted = Array.from(new Set(ids.filter(isObjectIdString)));
  if (wanted.length === 0) return new Set();
  const owner = new mongoose.Types.ObjectId(ownerId);
  const wantedIds = wanted.map((id) => new mongoose.Types.ObjectId(id));

  const [accounts, relations, coParticipants] = await Promise.all([
    // An Admin is never addable; an account with no role field is a User.
    User.find({ _id: { $in: wantedIds }, ...FINDABLE }).select("_id").lean(),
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
