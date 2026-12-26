import mongoose from "mongoose";
import { NextResponse } from "next/server";

import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { FINDABLE } from "@/lib/findableUser";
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

    const [incomingRelations, outgoingRelations] = await Promise.all([
      FriendRelation.find({ status: "pending", addresseeId: me })
        .select("requesterId")
        .lean(),
      FriendRelation.find({ status: "pending", requesterId: me })
        .select("addresseeId")
        .lean(),
    ]);

    const incomingIds = incomingRelations
      .map((relation) => String((relation as { requesterId: unknown }).requesterId))
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    const outgoingIds = outgoingRelations
      .map((relation) => String((relation as { addresseeId: unknown }).addresseeId))
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .map((id) => new mongoose.Types.ObjectId(id));

    // An Admin cannot be a friend, so a pending request whose other side is an Admin
    // (stored before the promotion) is left out; a missing role is a User. So is a
    // deleted user.
    const [incomingUsers, outgoingUsers] = await Promise.all([
      incomingIds.length
        ? User.find({ _id: { $in: incomingIds }, ...FINDABLE }).select("_id name email").lean()
        : [],
      outgoingIds.length
        ? User.find({ _id: { $in: outgoingIds }, ...FINDABLE }).select("_id name email").lean()
        : [],
    ]);

    return NextResponse.json({ incoming: incomingUsers, outgoing: outgoingUsers });
  } catch (error) {
    console.error("Error fetching friend requests:", error);
    return NextResponse.json({ error: "Failed to fetch friend requests" }, { status: 500 });
  }
}
