// What an erasure takes out of an audit row (docs/adr/0002). Used by the erasure
// itself for the rows it finds, and by the audit writer for a row that was
// written after it.

import mongoose from "mongoose";
import { DELETED_USER_NAME } from "@/lib/deletedUser";
import AuditLog, { type IAuditLog } from "@/models/auditLog";
import Bill from "@/models/bill";
import User from "@/models/user";

/** Who acted, on the person's own rows and on the system's rows about them. */
export const NO_ORIGIN = { actorEmail: null, ip: null, userAgent: null };
/** Personal texts in a row by the person or about their account. */
export const PERSONAL_META = { "meta.name": 1, "meta.email": 1, "meta.reason": 1 } as const;

/**
 * Blanks a row just written when it is by or about a deleted user. A request can
 * be under way while its account is erased: sign-in, a slow mail. Asked after
 * the row is stored, not before: an erasure sweeps the trail after the tombstone
 * is there, so either it finds the row or this finds the tombstone.
 */
export async function blankIfDeleted(row: IAuditLog): Promise<void> {
  const target = row.targetType === "user" ? row.targetId : null;
  const ids = [row.actorId, target].filter((id): id is string => mongoose.isObjectIdOrHexString(id));
  const gone = new Set(
    ids.length === 0 ? [] : (await User.find({ _id: { $in: ids }, deletedAt: { $ne: null } }).select("_id").lean()).map((u) => String(u._id)),
  );
  const byThem = gone.has(row.actorId);
  const aboutThem = target !== null && gone.has(target);
  const unset: Record<string, 1> = byThem || aboutThem ? { ...PERSONAL_META } : {};
  if (byThem || (await namesErased(row))) unset["meta.participant"] = 1;
  if (Object.keys(unset).length === 0) return;
  const noOrigin = byThem || (aboutThem && row.actorId === "system");
  await AuditLog.updateOne({ _id: row._id }, { $unset: unset, ...(noOrigin ? { $set: NO_ORIGIN } : {}) });
}

/** Whether a payment row names someone whose name on that bill was replaced since. */
async function namesErased(row: IAuditLog): Promise<boolean> {
  const name = row.meta?.participant;
  if (typeof name !== "string" || row.targetType !== "bill" || row.actorId.startsWith("guest:")) return false;
  const bill = await Bill.findById(row.targetId).select("participants.name").lean<{ participants?: Array<{ name?: string }> } | null>();
  const names = (bill?.participants ?? []).map((p) => p.name);
  return names.includes(DELETED_USER_NAME) && !names.includes(name);
}
