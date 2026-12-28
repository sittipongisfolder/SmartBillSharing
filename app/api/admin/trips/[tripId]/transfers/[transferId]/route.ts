import { NextResponse } from "next/server";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit";
import { formatAmount } from "@/lib/money";
import { connectMongoDB } from "@/lib/mongodb";
import { notifyTransfer } from "@/lib/trip/notices";
import { refuse } from "@/lib/trip/route";
import { adminTripOf, closeIfDone, confirmByHand } from "@/lib/trip/store";
import { isObjectIdString } from "@/lib/validation";
import Trip, { type ITrip } from "@/models/trip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Confirms a Transfer in place of a receiver who is gone. Only the receiver can take it back. */
export async function PATCH(_req: Request, context: { params: Promise<{ tripId: string; transferId: string }> }) {
  try {
    const admin = await requireAdmin();
    if (!isAdminUser(admin)) return admin;
    const { tripId, transferId } = await context.params;
    await connectMongoDB();
    const trip = isObjectIdString(tripId) ? await Trip.findById(tripId).lean<ITrip>() : null;
    const transfer = trip?.transfers.find((t) => String(t._id) === transferId);
    if (!trip || !transfer) return refuse(404, "ไม่พบรายการโอนนี้");
    const named = (await adminTripOf(trip._id))?.transfers.find((t) => t._id === transferId);

    if (!(await confirmByHand(tripId, transferId, true))) return refuse(409, "รายการนี้ยืนยันไปแล้ว หรือทริปถูกเปิดกลับมาแก้");
    await recordAudit({
      actor: { kind: "user", id: admin.id, email: admin.email },
      action: "ADMIN_TRANSFER_CONFIRMED",
      targetType: "trip",
      targetId: tripId,
      meta: { title: trip.name, amount: transfer.amount, byHand: true },
    });
    // Told also when it closes the trip: that notice does not say who confirmed.
    const amount = formatAmount(transfer.amount);
    await notifyTransfer(trip, String(transfer.fromId), `ผู้ดูแลระบบยืนยันแทน ${named?.to ?? "ผู้รับ"} ว่าได้รับ ${amount} บาทจากคุณแล้ว`);
    await notifyTransfer(trip, String(transfer.toId), `ผู้ดูแลระบบยืนยันแทนคุณว่าได้รับ ${amount} บาทจาก ${named?.from ?? "ผู้โอน"} แล้ว`);
    return NextResponse.json({ ok: true, closed: await closeIfDone(tripId) });
  } catch (error) {
    console.error("ADMIN TRANSFER ERROR:", error);
    return refuse(500, "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง");
  }
}
