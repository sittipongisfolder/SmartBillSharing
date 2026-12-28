import { NextResponse } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import Bill from "@/models/bill";
import Trip from "@/models/trip";
import AuditLog from "@/models/auditLog";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { bangkokStartOfDay } from "@/lib/adminQuery";
import { auditMetaForDisplay } from "@/lib/auditMeta";
import { DUE_OF_UNPAID_ROW, NOT_OWNER_ROW } from "@/lib/billStatus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAY = 24 * 60 * 60 * 1000;

export async function GET() {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  await connectMongoDB();
  const today = bangkokStartOfDay();
  const weekAgo = new Date(Date.now() - 7 * DAY);
  const fortnight = new Date(today.getTime() - 13 * DAY);

  const published = { stage: { $ne: "draft" as const } };
  const alive = { deletedAt: null };

  const [
    totalUsers,
    newUsersWeek,
    suspendedUsers,
    lineLinked,
    publishedBills,
    draftBills,
    billsToday,
    openBills,
    paidBills,
    outstanding,
    outstandingTrips,
    perDay,
    attention,
    recent,
  ] = await Promise.all([
    User.countDocuments(alive),
    User.countDocuments({ ...alive, createdAt: { $gte: weekAgo } }),
    User.countDocuments({ ...alive, disabledAt: { $ne: null } }),
    User.countDocuments({ ...alive, "line.userId": { $type: "string" } }),
    Bill.countDocuments(published),
    Bill.countDocuments({ stage: "draft" }),
    Bill.countDocuments({ ...published, createdAt: { $gte: today } }),
    Bill.countDocuments({ ...published, billStatus: { $in: ["unpaid", "pending"] } }),
    Bill.countDocuments({ ...published, billStatus: "paid" }),
    // What participants still owe their bill owners, across published bills.
    Bill.aggregate<{ amount: number; shares: number }>([
      { $match: { ...published, tripId: null } },
      { $unwind: "$participants" },
      {
        $match: {
          "participants.paymentStatus": "unpaid",
          $expr: NOT_OWNER_ROW,
        },
      },
      { $group: { _id: null, amount: { $sum: DUE_OF_UNPAID_ROW }, shares: { $sum: 1 } } },
    ]),
    // A trip's bills are owed as its open Transfers, once it is summed up.
    Trip.aggregate<{ amount: number; shares: number }>([
      { $match: { status: "summed" } },
      { $unwind: "$transfers" },
      { $match: { "transfers.status": "unpaid" } },
      { $group: { _id: null, amount: { $sum: "$transfers.amount" }, shares: { $sum: 1 } } },
    ]),
    Bill.aggregate<{ _id: string; bills: number; amount: number }>([
      { $match: { ...published, createdAt: { $gte: fortnight } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Bangkok" } },
          bills: { $sum: 1 },
          amount: { $sum: "$totalPrice" },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    AuditLog.countDocuments({
      action: { $in: ["LOGIN_FAILED", "LOGIN_BLOCKED", "SLIP_REJECTED"] },
      createdAt: { $gte: new Date(Date.now() - DAY) },
    }),
    AuditLog.find({}).sort({ createdAt: -1 }).limit(8).lean(),
  ]);

  // Every one of the last 14 days, with 0 for a day without bills.
  const byDay = new Map(perDay.map((d) => [d._id, d]));
  const days = Array.from({ length: 14 }, (_, i) => {
    const date = new Date(fortnight.getTime() + i * DAY + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const row = byDay.get(date);
    return { date, bills: row?.bills ?? 0, amount: Math.round((row?.amount ?? 0) * 100) / 100 };
  });

  return NextResponse.json({
    ok: true,
    stats: {
      totalUsers,
      newUsersWeek,
      suspendedUsers,
      lineLinked,
      publishedBills,
      draftBills,
      billsToday,
      openBills,
      paidBills,
      outstandingAmount: Math.round(((outstanding[0]?.amount ?? 0) + (outstandingTrips[0]?.amount ?? 0)) * 100) / 100,
      outstandingShares: (outstanding[0]?.shares ?? 0) + (outstandingTrips[0]?.shares ?? 0),
      attentionLastDay: attention,
    },
    days,
    recent: recent.map((r) => ({
      id: String(r._id),
      action: r.action,
      actorId: r.actorId,
      actorEmail: r.actorEmail,
      targetType: r.targetType,
      targetId: r.targetId,
      meta: auditMetaForDisplay(r.action, r.meta),
      createdAt: r.createdAt,
    })),
  });
}
