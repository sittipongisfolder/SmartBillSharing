import mongoose from "mongoose";
import { NextRequest, NextResponse } from "next/server";

import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import FriendRelation, { buildPairKey } from "@/models/friendRelation";

export async function GET(req: NextRequest) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    const targetUserId = req.nextUrl.searchParams.get("userId")?.trim() ?? "";
    if (!targetUserId) {
      return NextResponse.json({ error: "ต้องระบุ userId" }, { status: 400 });
    }

    if (!mongoose.Types.ObjectId.isValid(sessionUser.id) || !mongoose.Types.ObjectId.isValid(targetUserId)) {
      return NextResponse.json({ error: "รหัสผู้ใช้ไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const relation = await FriendRelation.findOne({
      pairKey: buildPairKey(sessionUser.id, targetUserId),
    })
      .select("status requesterId")
      .lean();

    const requesterId = relation ? String((relation as { requesterId: unknown }).requesterId) : "";
    const statusRaw = relation ? String((relation as { status: unknown }).status) : "";

    const isFriend = statusRaw === "accepted";
    const hasOutgoing = statusRaw === "pending" && requesterId === sessionUser.id;
    const hasIncoming = statusRaw === "pending" && requesterId === targetUserId;

    return NextResponse.json({
      isFriend,
      hasOutgoing,
      hasIncoming,
      status: isFriend ? "friend" : hasOutgoing ? "request-sent" : hasIncoming ? "request-received" : "none",
    });
  } catch (error) {
    console.error("Error checking request status:", error);
    return NextResponse.json({ error: "Failed to check request status" }, { status: 500 });
  }
}
