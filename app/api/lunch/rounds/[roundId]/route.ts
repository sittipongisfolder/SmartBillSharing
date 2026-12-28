import { NextRequest, NextResponse } from "next/server";
import { onRound } from "@/lib/lunch/roundRoute";
import { deleteRound, roundFor, viewRound } from "@/lib/lunch/rounds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ roundId: string }> };
const GONE = "ไม่พบรอบนี้ อาจหมดเวลาแล้ว (รอบหนึ่งอยู่ได้ 24 ชั่วโมง)";

/** The round, for the people on it. */
export const GET = (_req: NextRequest, ctx: Ctx) =>
  onRound(async (user) => {
    const round = await roundFor((await ctx.params).roundId, user.id);
    return round ? NextResponse.json({ round: await viewRound(round, user.id) }) : NextResponse.json({ error: GONE }, { status: 404 });
  });

/** The maker takes the round away. */
export const DELETE = (_req: NextRequest, ctx: Ctx) =>
  onRound(async (user) => ((await deleteRound((await ctx.params).roundId, user.id)) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: GONE }, { status: 404 })));
