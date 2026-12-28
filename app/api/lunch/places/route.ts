import { NextRequest, NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { addPlace } from "@/lib/lunch/store";
import { connectMongoDB } from "@/lib/mongodb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Adds a shop to the caller's own list. */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    const body = (await req.json().catch(() => null)) as { name?: unknown; mapUrl?: unknown } | null;
    await connectMongoDB();
    const added = await addPlace(user.id, body);
    return added.ok ? NextResponse.json({ place: added.place }, { status: 201 }) : NextResponse.json({ error: added.error }, { status: added.status });
  } catch (error) {
    console.error("LUNCH PLACE ERROR:", error);
    return NextResponse.json({ error: "เพิ่มร้านไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
