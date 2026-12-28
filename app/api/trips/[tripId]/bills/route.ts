import { NextRequest, NextResponse } from "next/server";
import { notifyTripBill } from "@/lib/trip/notices";
import { onTrip, refuseWith, type TripContext } from "@/lib/trip/route";
import { joinableBills, joinTrip, leaveTrip } from "@/lib/trip/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const billIdOf = async (req: NextRequest) => String(((await req.json().catch(() => null)) as { billId?: unknown } | null)?.billId ?? "");

/** The caller's own bills that could join, or why not. */
export const GET = (_req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => NextResponse.json({ bills: await joinableBills(trip, user.id) }));

/** Puts an opened bill of the caller's on the trip. */
export const POST = (req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => {
    const billId = await billIdOf(req);
    const joined = await joinTrip(String(trip._id), billId, user.id);
    if (!joined.ok) return refuseWith(joined);
    await notifyTripBill(String(trip._id), billId, user.id);
    return NextResponse.json({ ok: true });
  });

/** Takes it off again. */
export const DELETE = (req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => {
    const left = await leaveTrip(String(trip._id), await billIdOf(req), user.id);
    return left.ok ? NextResponse.json({ ok: true }) : refuseWith(left);
  });
