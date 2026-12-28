import { NextRequest, NextResponse } from "next/server";
import { recordAudit, userActor } from "@/lib/audit";
import { addSatang, fromSatang, toSatang } from "@/lib/money";
import { notifyTripReopened, notifyTripSummed } from "@/lib/trip/notices";
import { onTrip, refuse, refuseWith, type TripContext } from "@/lib/trip/route";
import type { Transfer } from "@/lib/trip/settle";
import { reopen, summarize } from "@/lib/trip/store";
import Trip, { type ITrip } from "@/models/trip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function transfersOf(body: unknown): Transfer[] | null {
  const sent = (body as { transfers?: unknown } | null)?.transfers;
  if (!Array.isArray(sent)) return null;
  return sent.map((t: Partial<Transfer> | null) => ({ from: String(t?.from ?? ""), to: String(t?.to ?? ""), amount: Number(t?.amount) || 0 }));
}

/** Ends the trip. The body holds the Transfers its maker was shown. */
export const POST = (req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => {
    const shown = transfersOf(await req.json().catch(() => null));
    if (!shown) return refuse(400, "ข้อมูลไม่ถูกต้อง");
    const tripId = String(trip._id);
    const summary = await summarize(tripId, user.id, shown);
    if (!summary.ok) return summary.changed ? NextResponse.json({ ok: false, error: summary.error, changed: true }, { status: 409 }) : refuseWith(summary);
    const { transfers } = summary;
    await recordAudit({
      actor: userActor(user),
      action: "TRIP_SUMMED",
      targetType: "trip",
      targetId: tripId,
      meta: { title: trip.name, amount: fromSatang(addSatang(...transfers.map((t) => toSatang(t.amount)))) },
    });
    // Read again: the Summary may have put a person of a bill back on the trip.
    await notifyTripSummed((await Trip.findById(trip._id).lean<ITrip>()) ?? trip, transfers);
    return NextResponse.json({ ok: true });
  });

/** Opens it again. */
export const DELETE = (_req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => {
    const opened = await reopen(String(trip._id), user.id);
    if (!opened.ok) return refuseWith(opened);
    await recordAudit({ actor: userActor(user), action: "TRIP_REOPENED", targetType: "trip", targetId: String(trip._id), meta: { title: trip.name } });
    await notifyTripReopened(trip, user.id);
    return NextResponse.json({ ok: true });
  });
