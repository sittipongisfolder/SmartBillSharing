import { NextRequest, NextResponse } from "next/server";
import { isSessionUser, requireUser } from "@/lib/adminAuth";
import { recordAudit, userActor } from "@/lib/audit";
import { isBillOwner } from "@/lib/billAccess";
import type { RemindPerson } from "@/lib/client/remind";
import { connectMongoDB } from "@/lib/mongodb";
import { peopleToRemind, remindAll, type RemindBill } from "@/lib/remind";
import { TRIP_BILL_TEXT } from "@/lib/trip/store";
import { isObjectIdString } from "@/lib/validation";
import Bill from "@/models/bill";
import User from "@/models/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ billId: string }> };
type SessionUser = Extract<Awaited<ReturnType<typeof requireUser>>, { id: string }>;

/** The bill when this person may ask for its money: its Owner, once it is opened. Else the refusal. */
async function ownOpenedBill(context: RouteContext): Promise<{ bill: RemindBill; user: SessionUser } | NextResponse> {
  const user = await requireUser();
  if (!isSessionUser(user)) return user;
  const { billId } = await context.params;
  if (!isObjectIdString(billId)) return NextResponse.json({ error: "ไม่พบบิลนี้" }, { status: 404 });

  await connectMongoDB();
  const bill = await Bill.findById(billId).select("title stage tripId createdBy participants").lean<RemindBill & { stage?: string; tripId?: unknown }>();
  if (!bill) return NextResponse.json({ error: "ไม่พบบิลนี้" }, { status: 404 });
  if (!isBillOwner(bill, user.id)) return NextResponse.json({ error: "เจ้าของบิลเท่านั้นที่ทวงได้" }, { status: 403 });
  if (bill.stage === "draft") return NextResponse.json({ error: "บิลนี้ยังเป็นฉบับร่าง เปิดบิลก่อนจึงจะทวงได้" }, { status: 409 });
  if (bill.tripId) return NextResponse.json({ error: TRIP_BILL_TEXT }, { status: 409 });
  return { bill, user };
}

/** Who still owes, and who can be asked now. */
export async function GET(_req: NextRequest, context: RouteContext) {
  try {
    const own = await ownOpenedBill(context);
    if (own instanceof NextResponse) return own;
    const people = (await peopleToRemind(own.bill)).map(({ userId, name, state }): RemindPerson => ({ userId, name, state }));
    return NextResponse.json({ people });
  } catch (error) {
    console.error("REMIND LIST ERROR:", error);
    return NextResponse.json({ error: "โหลดข้อมูลไม่สำเร็จ" }, { status: 500 });
  }
}

/** Asks everyone who still owes and was not asked today. */
export async function POST(_req: NextRequest, context: RouteContext) {
  try {
    const own = await ownOpenedBill(context);
    if (own instanceof NextResponse) return own;
    const { bill, user } = own;
    const owner = await User.findById(user.id).select("name").lean<{ name?: string }>();
    const results = await remindAll(bill, owner?.name ?? "เจ้าของบิล");
    if (results.length === 0) return NextResponse.json({ error: "ไม่มีใครค้างจ่ายในบิลนี้แล้ว" }, { status: 409 });

    const rows = results.filter(({ outcome }) => outcome === "line" || outcome === "app" || outcome === "lineFailed").length;
    if (rows > 0) {
      await recordAudit({ actor: userActor(user), action: "PAYMENT_REMINDED", targetType: "bill", targetId: String(bill._id), meta: { people: rows } });
    }
    return NextResponse.json({ results });
  } catch (error) {
    console.error("REMIND ERROR:", error);
    return NextResponse.json({ error: "ทวงไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 500 });
  }
}
