import { NextRequest, NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { recordAudit, userActor } from "@/lib/audit";
import { connectMongoDB } from "@/lib/mongodb";
import { notifyTripAdded } from "@/lib/trip/notices";
import { refuse, refuseWith } from "@/lib/trip/route";
import { cleanTripName, createTrip, listTrips } from "@/lib/trip/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The trips the caller is on. */
export async function GET() {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    await connectMongoDB();
    return NextResponse.json({ trips: await listTrips(user.id) });
  } catch (error) {
    console.error("TRIP LIST ERROR:", error);
    return refuse(500, "โหลดทริปไม่สำเร็จ");
  }
}

/** Makes a trip with friends of the caller, who is its maker. */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser();
    if (!isSessionUser(user)) return user;
    const body = (await req.json().catch(() => null)) as { name?: unknown; people?: unknown } | null;
    const name = cleanTripName(body?.name);
    if (!name) return refuse(400, "กรุณาตั้งชื่อทริป");

    await connectMongoDB();
    const made = await createTrip(name, user.id, Array.isArray(body?.people) ? body.people.map(String) : []);
    if (!made.ok) return refuseWith(made);
    const { trip } = made;
    const tripId = String(trip._id);
    await recordAudit({ actor: userActor(user), action: "TRIP_CREATED", targetType: "trip", targetId: tripId, meta: { title: name, people: trip.people.length } });
    await notifyTripAdded(trip, trip.people.map(String).filter((id) => id !== user.id), user.name ?? "เพื่อน");
    return NextResponse.json({ tripId }, { status: 201 });
  } catch (error) {
    console.error("TRIP CREATE ERROR:", error);
    return refuse(500, "สร้างทริปไม่สำเร็จ กรุณาลองอีกครั้ง");
  }
}
