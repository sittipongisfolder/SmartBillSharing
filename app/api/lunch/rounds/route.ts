import { NextRequest, NextResponse } from "next/server";
import { onRound, refuse } from "@/lib/lunch/roundRoute";
import { createRound, roundsOf } from "@/lib/lunch/rounds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The living rounds the caller is on. */
export const GET = () => onRound(async (user) => NextResponse.json({ rounds: await roundsOf(user.id) }));

/** Shares a round: the caller's short list of shops, with the friends chosen for it. */
export const POST = (req: NextRequest) =>
  onRound(async (user) => {
    const made = await createRound(user.id, user.name ?? "เพื่อน", (await req.json().catch(() => null)) as { people?: unknown; shops?: unknown } | null);
    return made.ok ? NextResponse.json({ roundId: made.roundId }, { status: 201 }) : refuse(made);
  });
