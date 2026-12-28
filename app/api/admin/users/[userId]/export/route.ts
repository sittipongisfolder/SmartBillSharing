import { NextResponse } from "next/server";
import mongoose from "mongoose";
import LunchPlace from "@/models/lunchPlace";
import Trip from "@/models/trip";
import User from "@/models/user";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import Notification from "@/models/notification";
import NotificationSettings from "@/models/notificationSettings";
import AuditLog from "@/models/auditLog";
import { actorRefused, lastAdminRefused, refusal, withGuardedAccount } from "@/lib/adminAccountGuard";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { AUDIT_EXPORT_LIMIT } from "@/lib/adminQuery";
import { recordAudit } from "@/lib/audit";
import { idOf } from "@/lib/billAccess";
import { buildUserExport, type UserExportRows } from "@/lib/userExport";
import { isObjectIdString } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ userId: string }> };

/** Everything the file is built from. Lists are newest first; null when there is no such account. */
async function loadRows(userId: string): Promise<UserExportRows | null> {
  const me = new mongoose.Types.ObjectId(userId);
  const newest = { createdAt: -1 } as const;
  const [user, settings, relations, created, joined, notices, auditRows, trips, places] = await Promise.all([
    User.findById(me)
      .select("name email role createdAt updatedAt disabledAt passwordChangedAt bank bankAccountNumber bankAccountName promptPayPhone line lineNotifyEnabled")
      .lean<UserExportRows["user"] | null>(),
    NotificationSettings.findOne({ userId: me })
      .select("remindersEnabled dailySummaryEnabled dailySummaryHour enabledTypes")
      .lean<UserExportRows["settings"]>(),
    FriendRelation.find({ $or: [{ requesterId: me }, { addresseeId: me }] })
      .select("requesterId addresseeId status createdAt respondedAt")
      .sort(newest)
      .lean<UserExportRows["relations"]>(),
    Bill.find({ createdBy: me })
      .select("title description stage billStatus totalPrice splitType createdAt publishedAt receiptImageUrl createdBy tripId items participants")
      .sort(newest)
      .lean<UserExportRows["created"]>(),
    // Someone else's draft is not shown to the people on it, so it is not here either.
    Bill.find({ "participants.userId": me, createdBy: { $ne: me }, stage: { $ne: "draft" } })
      .select("title totalPrice createdAt publishedAt createdBy tripId participants")
      .sort(newest)
      .lean<UserExportRows["joined"]>(),
    Notification.find({ userId: me })
      .select("type title message billId isRead createdAt")
      .sort(newest)
      .lean<UserExportRows["notices"]>(),
    AuditLog.find({ $or: [{ actorId: userId }, { targetType: "user", targetId: userId }] })
      .sort(newest)
      .limit(AUDIT_EXPORT_LIMIT)
      .lean<UserExportRows["auditRows"]>(),
    Trip.find({ people: me })
      .select("name status makerId createdAt summedAt closedAt transfers")
      .sort(newest)
      .lean<UserExportRows["trips"]>(),
    LunchPlace.find({ ownerId: me }).select("name mapUrl createdAt").sort(newest).lean<UserExportRows["places"]>(),
  ]);
  if (!user) return null;

  const others = [...relations.flatMap((r) => [r.requesterId, r.addresseeId]), ...joined.map((b) => b.createdBy), ...trips.flatMap((t) => (t.transfers ?? []).flatMap((x) => [x.fromId, x.toId]))];
  const named = await User.find({ _id: { $in: others as mongoose.Types.ObjectId[] } }).select("name").lean();
  const names = new Map(named.map((u) => [idOf(u._id), u.name]));
  return { user, settings, relations, created, joined, notices, auditRows, trips, places, names };
}

/**
 * One person's data as a JSON download, for an Admin to hand to them. The
 * content rules are in lib/userExport.ts. Refused for the Admin's own account
 * and the last active admin, as a suspension is.
 */
export async function GET(_req: Request, ctx: RouteContext) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  // The same id in capitals is the same account; stored ids are lower case.
  const userId = (await ctx.params).userId.toLowerCase();
  if (!isObjectIdString(userId)) return refusal(404, "ไม่พบผู้ใช้นี้");
  if (userId === admin.id) return refusal(409, "ดาวน์โหลดข้อมูลของบัญชีตัวเองไม่ได้");

  // The lock covers the refusals only. It is there so that the count of active
  // admins and a write that removes one cannot interleave; the export removes
  // no admin, so the loading and the audit row need not hold up other actions.
  const refused = await withGuardedAccount(
    userId,
    async (fresh) => {
      const why = (await lastAdminRefused(userId, fresh)) ?? (await actorRefused(admin.id));
      return why && refusal(why.status, why.error);
    },
  );
  if (refused) return refused;

  const rows = await loadRows(userId);
  if (!rows) return refusal(404, "ไม่พบผู้ใช้นี้");
  const now = new Date();
  const file = buildUserExport(rows, now);

  const slips = [...file.billsJoined, ...file.billsCreated.flatMap((b) => b.participants)].filter((row) => row.slip);
  const recorded = await recordAudit({
    actor: { kind: "user", id: admin.id, email: admin.email },
    action: "ADMIN_USER_EXPORTED",
    targetType: "user",
    targetId: userId,
    meta: {
      friends: file.friends.length,
      billsCreated: file.billsCreated.length,
      billsJoined: file.billsJoined.length,
      slips: slips.length,
      notices: file.notices.length,
      auditRows: file.auditRows.length,
    },
  });
  // Personal data never leaves without a trace of who took it.
  if (!recorded) return refusal(500, "บันทึกการดาวน์โหลดไม่สำเร็จ จึงยังไม่ได้ส่งไฟล์ กรุณาลองอีกครั้ง");

  // Sent as a stream, and without indentation: Vercel refuses a non-streamed
  // answer above 4.5 MB.
  return new NextResponse(new Blob([JSON.stringify(file)]).stream(), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="smartbill-user-${userId}-${now.toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
    },
  });
}
