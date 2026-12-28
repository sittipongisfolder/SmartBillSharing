import { NextRequest, NextResponse } from "next/server";
import { recordAudit, userActor } from "@/lib/audit";
import { notifyTripAdded } from "@/lib/trip/notices";
import { onTrip, refuse, refuseWith, type TripContext } from "@/lib/trip/route";
import { addPeople, cleanTripName, deleteTrip, removePerson, viewTrip } from "@/lib/trip/store";
import Trip from "@/models/trip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAKER_ONLY = "คนสร้างทริปเท่านั้นที่ทำได้";

export const GET = (_req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => NextResponse.json({ trip: await viewTrip(trip, user.id) }));

/** One change at a time: `name`, `add` (account ids) or `remove` (one id; one's own to leave). */
export const PATCH = (req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => {
    const body = (await req.json().catch(() => null)) as { name?: unknown; add?: unknown; remove?: unknown } | null;
    const isMaker = String(trip.makerId) === user.id;
    if (!isMaker && body?.remove !== user.id) return refuse(403, MAKER_ONLY);

    if (typeof body?.remove === "string") {
      const done = await removePerson(trip, body.remove);
      return done.ok ? NextResponse.json({ ok: true }) : refuseWith(done);
    }
    if (Array.isArray(body?.add)) {
      const done = await addPeople(trip, user.id, body.add.map(String));
      if (!done.ok) return refuseWith(done);
      await notifyTripAdded(trip, done.added, user.name ?? "เพื่อน");
      return NextResponse.json({ ok: true });
    }
    const name = cleanTripName(body?.name);
    if (!name) return refuse(400, "กรุณาตั้งชื่อทริป");
    await Trip.updateOne({ _id: trip._id }, { $set: { name } });
    return NextResponse.json({ ok: true });
  });

export const DELETE = (_req: NextRequest, context: TripContext) =>
  onTrip(context, async ({ trip, user }) => {
    if (String(trip.makerId) !== user.id) return refuse(403, MAKER_ONLY);
    const done = await deleteTrip(trip);
    if (!done.ok) return refuseWith(done);
    await recordAudit({ actor: userActor(user), action: "TRIP_DELETED", targetType: "trip", targetId: String(trip._id), meta: { title: trip.name } });
    return NextResponse.json({ ok: true });
  });
