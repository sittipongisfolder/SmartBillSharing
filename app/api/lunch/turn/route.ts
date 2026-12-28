import { NextRequest, NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { turnFor } from "@/lib/lunch/store";
import { connectMongoDB } from "@/lib/mongodb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "ตาใครจ่าย": whose turn it is among the caller and the accounts in `with`, from the bills they all share. */
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    const withIds = (req.nextUrl.searchParams.get("with") ?? "").split(",").slice(0, 50);
    await connectMongoDB();
    return NextResponse.json({ turn: await turnFor(user.id, withIds) });
  } catch (error) {
    console.error("LUNCH TURN ERROR:", error);
    return NextResponse.json({ error: "ดูตาใครจ่ายไม่สำเร็จ" }, { status: 500 });
  }
}
