import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/authOptions";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import Bill from "@/models/bill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session || session.user.role !== "admin") {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  await connectMongoDB();

  try {
    const allUsers = await User.find().select("_id name email role").sort({ name: 1 }).limit(1000).lean();

    // One query for every user's bill count and total, not one query per user.
    const totals = await Bill.aggregate<{ _id: unknown; bills: number; total: number }>([
      { $match: { stage: { $ne: "draft" } } },
      { $group: { _id: "$createdBy", bills: { $sum: 1 }, total: { $sum: "$totalPrice" } } },
    ]);
    const totalsByUser = new Map(totals.map((row) => [String(row._id), row]));

    const items = allUsers.map((u) => {
      const row = totalsByUser.get(String(u._id));
      return {
        id: String(u._id),
        name: u.name,
        email: u.email,
        userId: String(u._id),
        role: u.role || "user",
        bills: row?.bills ?? 0,
        total: row?.total ?? 0,
      };
    });

    return NextResponse.json({
      ok: true,
      items,
    });
  } catch (e) {
    console.error("Error fetching users:", e);
    return NextResponse.json(
      { ok: false, error: "Failed to fetch users" },
      { status: 500 }
    );
  }
}
