import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import Bill from "@/models/bill";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { escapeRegex } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const toInt = (v: string | null, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

/** Accounts, a page at a time: search by name or email, filter by role or state. */
export async function GET(req: Request) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  await connectMongoDB();
  const url = new URL(req.url);
  const q = url.searchParams.get("q")?.trim().slice(0, 100) ?? "";
  const role = url.searchParams.get("role")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  const page = Math.max(1, toInt(url.searchParams.get("page"), 1));
  const limit = Math.min(100, Math.max(10, toInt(url.searchParams.get("limit"), 20)));

  const match: Record<string, unknown> = {};
  if (q) {
    const pattern = { $regex: escapeRegex(q), $options: "i" };
    match.$or = [{ name: pattern }, { email: pattern }];
  }
  if (role === "admin" || role === "user") match.role = role === "user" ? { $ne: "admin" } : "admin";
  if (state === "suspended") match.disabledAt = { $ne: null };
  if (state === "active") match.disabledAt = null;

  const [total, users] = await Promise.all([
    User.countDocuments(match),
    User.find(match)
      .select("_id name email role createdAt disabledAt line.userId bank")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  // Bill counts for this page only, in one query.
  const ids = users.map((u) => u._id as mongoose.Types.ObjectId);
  const counts = ids.length
    ? await Bill.aggregate<{ _id: mongoose.Types.ObjectId; bills: number; total: number }>([
        { $match: { createdBy: { $in: ids }, stage: { $ne: "draft" } } },
        { $group: { _id: "$createdBy", bills: { $sum: 1 }, total: { $sum: "$totalPrice" } } },
      ])
    : [];
  const countBy = new Map(counts.map((c) => [String(c._id), c]));

  return NextResponse.json({
    ok: true,
    page,
    limit,
    total,
    items: users.map((u) => {
      const id = String(u._id);
      const c = countBy.get(id);
      return {
        id,
        name: u.name,
        email: u.email,
        role: u.role === "admin" ? "admin" : "user",
        createdAt: (u as { createdAt?: Date }).createdAt ?? null,
        suspended: !!(u as { disabledAt?: Date | null }).disabledAt,
        lineLinked: typeof (u as { line?: { userId?: unknown } }).line?.userId === "string",
        bills: c?.bills ?? 0,
        billTotal: Math.round((c?.total ?? 0) * 100) / 100,
      };
    }),
  });
}
