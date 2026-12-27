// app/api/line/status/route.ts
import { NextResponse } from "next/server";
import { requireUser, isSessionUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const sessionUser = await requireUser();
  if (!isSessionUser(sessionUser)) return sessionUser;

  const userId = sessionUser.id;

  await connectMongoDB();
  const u = await User.findById(userId).select("line lineNotifyEnabled");
  if (!u) {
    return NextResponse.json(
      { ok: false, message: "LINE status is available for registered users only" },
      { status: 403 },
    );
  }

  const linked = !!u?.line?.userId;
  return NextResponse.json({
    ok: true,
    linked,
    lineNotifyEnabled: u?.lineNotifyEnabled ?? true,
    linkedAt: u?.line?.linkedAt ?? null,
  });
}