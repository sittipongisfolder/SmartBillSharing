import mongoose from "mongoose";
import { NextRequest, NextResponse } from "next/server";

import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import Notification from "@/models/notification";
import FriendRelation, { buildPairKey } from "@/models/friendRelation";

interface AcceptRequestBody {
  fromUserId?: string;
  notificationId?: string;
}

function parseId(raw: string): mongoose.Types.ObjectId | null {
  return mongoose.Types.ObjectId.isValid(raw) ? new mongoose.Types.ObjectId(raw) : null;
}

export async function POST(req: NextRequest) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;

    const { fromUserId, notificationId } = (await req.json()) as AcceptRequestBody;

    const currentUserId = parseId(sessionUser.id);
    if (!currentUserId) {
      return NextResponse.json({ error: "รหัสผู้ใช้ไม่ถูกต้อง" }, { status: 400 });
    }

    await connectMongoDB();

    let requesterId = fromUserId ? parseId(fromUserId) : null;

    if (!requesterId && notificationId && mongoose.Types.ObjectId.isValid(notificationId)) {
      const notification = await Notification.findOne({
        _id: new mongoose.Types.ObjectId(notificationId),
        userId: currentUserId,
        type: "FRIEND_REQUEST",
      })
        .select("fromUserId")
        .lean();

      const rawFrom = (notification as { fromUserId?: unknown } | null)?.fromUserId;
      if (rawFrom) {
        const fromId = String(rawFrom);
        requesterId = parseId(fromId);
      }
    }

    if (!requesterId) {
      return NextResponse.json({ error: "ไม่พบข้อมูลผู้ส่งคำขอ" }, { status: 400 });
    }

    // An Admin cannot be added as a friend: a request stored before the account was
    // promoted is answered as a request that does not exist, and nothing changes.
    const requester = (await User.findById(requesterId).select("name role").lean()) as { name?: string; role?: string } | null;
    if (requester?.role === "admin") {
      return NextResponse.json({ error: "ไม่พบคำขอจากผู้ใช้นี้" }, { status: 400 });
    }

    const relation = await FriendRelation.findOneAndUpdate(
      {
        pairKey: buildPairKey(currentUserId.toString(), requesterId.toString()),
        requesterId,
        addresseeId: currentUserId,
        status: "pending",
      },
      { $set: { status: "accepted", respondedAt: new Date() } },
      { new: true },
    ).lean();

    if (!relation) {
      return NextResponse.json({ error: "ไม่พบคำขอจากผู้ใช้นี้" }, { status: 400 });
    }

    const fromUserName = requester?.name?.trim() || "ผู้ใช้นี้";

    await Notification.updateMany(
      {
        userId: currentUserId,
        type: "FRIEND_REQUEST",
        fromUserId: requesterId,
      },
      {
        $set: {
          title: "เป็นเพื่อนกันแล้ว",
          message: `คุณและ ${fromUserName} เป็นเพื่อนกันแล้ว`,
          friendRequestStatus: "accepted",
          href: "/friends",
        },
      },
    );

    return NextResponse.json({ message: "ยอมรับคำขอเพื่อนสำเร็จ" });
  } catch (error) {
    console.error("Error accepting friend request:", error);
    return NextResponse.json({ error: "Failed to accept friend request" }, { status: 500 });
  }
}
