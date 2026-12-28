import { NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { lunchFor } from "@/lib/lunch/store";
import { connectMongoDB } from "@/lib/mongodb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What "กินไหนดี" knows on the server: the caller's own shops and what their bills say of each shop. */
export async function GET() {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    await connectMongoDB();
    return NextResponse.json(await lunchFor(user.id));
  } catch (error) {
    console.error("LUNCH ERROR:", error);
    return NextResponse.json({ error: "โหลดร้านไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
