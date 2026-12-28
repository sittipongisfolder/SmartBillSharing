// The part every route of a shared round has: the signed-in User, the database, and one answer for a failure.
import { NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { connectMongoDB } from "@/lib/mongodb";
import type { Refused } from "@/lib/lunch/rounds";

type SessionUser = { id: string; name?: string | null };

export const refuse = (refused: Refused) => NextResponse.json({ error: refused.error }, { status: refused.status });

export async function onRound(run: (user: SessionUser) => Promise<NextResponse>): Promise<NextResponse> {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user as NextResponse;
    await connectMongoDB();
    return await run(user);
  } catch (error) {
    console.error("LUNCH ROUND ERROR:", error);
    return NextResponse.json({ error: "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
