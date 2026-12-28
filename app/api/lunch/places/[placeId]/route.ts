import { NextRequest, NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { removePlace } from "@/lib/lunch/store";
import { connectMongoDB } from "@/lib/mongodb";
import { isObjectIdString } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Takes one shop off the caller's own list. Somebody else's is not found. */
export async function DELETE(_req: NextRequest, context: { params: Promise<{ placeId: string }> }) {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    const { placeId } = await context.params;
    await connectMongoDB();
    if (!isObjectIdString(placeId) || !(await removePlace(user.id, placeId))) return NextResponse.json({ error: "ไม่พบร้านนี้" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("LUNCH PLACE ERROR:", error);
    return NextResponse.json({ error: "เอาร้านออกไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
