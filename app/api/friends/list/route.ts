import mongoose from "mongoose";
import { NextResponse } from "next/server";

import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import FriendRelation from "@/models/friendRelation";

export async function GET() {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    if (!mongoose.Types.ObjectId.isValid(sessionUser.id)) {
      return NextResponse.json({ error: "รหัสผู้ใช้ไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    const me = new mongoose.Types.ObjectId(sessionUser.id);
    const relations = await FriendRelation.find({
      status: "accepted",
      $or: [{ requesterId: me }, { addresseeId: me }],
    })
      .select("requesterId addresseeId")
      .lean();

    const friendIds = Array.from(
      new Set(
        relations
          .map((relation) => {
            const requester = String((relation as { requesterId: unknown }).requesterId);
            const addressee = String((relation as { addresseeId: unknown }).addresseeId);
            return requester === String(me) ? addressee : requester;
          })
          .filter((id) => mongoose.Types.ObjectId.isValid(id)),
      ),
    ).map((id) => new mongoose.Types.ObjectId(id));

    const friends = friendIds.length
      ? await User.find({ _id: { $in: friendIds }, deletedAt: null }).select("_id name email").lean()
      : [];

    return NextResponse.json({ friends });
  } catch (error) {
    console.error("Error fetching friends:", error);
    return NextResponse.json({ error: "Failed to fetch friends" }, { status: 500 });
  }
}
