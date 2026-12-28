import { NextRequest, NextResponse } from "next/server";
import { onRound, refuse } from "@/lib/lunch/roundRoute";
import { spin } from "@/lib/lunch/rounds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The maker's spin: the server draws, so everyone on the round sees the same shop. */
export const POST = (_req: NextRequest, ctx: { params: Promise<{ roundId: string }> }) =>
  onRound(async (user) => {
    const done = await spin((await ctx.params).roundId, user.id);
    return done.ok ? NextResponse.json({ key: done.key }) : refuse(done);
  });
