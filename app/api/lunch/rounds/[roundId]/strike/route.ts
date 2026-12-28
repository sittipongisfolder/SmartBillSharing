import { NextRequest, NextResponse } from "next/server";
import { onRound, refuse } from "@/lib/lunch/roundRoute";
import { strike, unstrike } from "@/lib/lunch/rounds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ roundId: string }> };

/** The caller strikes one shop out of the round. */
export const POST = (req: NextRequest, ctx: Ctx) =>
  onRound(async (user) => {
    const body = (await req.json().catch(() => null)) as { key?: unknown } | null;
    const done = await strike((await ctx.params).roundId, user.id, body?.key);
    return done.ok ? NextResponse.json({ ok: true }) : refuse(done);
  });

/** The caller takes their strike back. */
export const DELETE = (_req: NextRequest, ctx: Ctx) =>
  onRound(async (user) => {
    const done = await unstrike((await ctx.params).roundId, user.id);
    return done.ok ? NextResponse.json({ ok: true }) : refuse(done);
  });
