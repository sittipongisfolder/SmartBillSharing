import { NextRequest, NextResponse } from 'next/server';
import { requireUser, isSessionUser } from '@/lib/adminAuth';
import Bill from '@/models/bill';
import { connectMongoDB } from '@/lib/mongodb';
import { idOf } from '@/lib/billAccess';
import { DELETED_OWES_TEXT, reopensForDeleted } from '@/lib/billParticipants';
import { computeBillStatus, isOwnerRow, isParticipantPaid, markPaidByHand, markUnpaidByHand, paidAmountOf, paidAndDue, type BillStatus } from '@/lib/billStatus';
import { BILL_CHANGED_TEXT, saveIfUnchanged } from '@/lib/billSave';
import { TRIP_BILL_TEXT } from '@/lib/trip/store';
import { isObjectIdString } from '@/lib/validation';
import { notifyBillStatusChanged, notifyBillClosed } from '@/lib/notify';
import { recordAudit } from '@/lib/audit';

interface UpdateParticipantBody {
  participantId?: unknown;
  userId?: unknown;
  guestId?: unknown;
  paymentStatus?: unknown;
}

interface ParticipantDoc {
  _id?: unknown;
  userId?: unknown;
  guestId?: unknown;
  kind?: 'user' | 'guest_placeholder' | 'guest';
  name: string;
  amount: number;
  paidAmount?: number;
  paymentStatus?: string;
  paidAt?: Date;
}

type RouteContext = { params: Promise<{ billId: string }> };

// The bill owner sets a payment status by hand, for example when someone paid
// in cash. A participant pays through the slip check, which verifies the slip
// itself; letting them call this would let anyone mark themselves paid.
export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const sessionUser = await requireUser();
    if (!isSessionUser(sessionUser)) return sessionUser;
    const sessionUserId = sessionUser.id;
    const { billId } = await context.params;
    if (!isObjectIdString(billId)) {
      return NextResponse.json({ error: 'Bill not found' }, { status: 404 });
    }

    const body = (await req.json().catch(() => null)) as UpdateParticipantBody | null;
    const targetParticipantId = isObjectIdString(body?.participantId) ? body.participantId : '';
    const targetUserId = isObjectIdString(body?.userId) ? body.userId : '';
    const targetGuestId = isObjectIdString(body?.guestId) ? body.guestId : '';

    if (!targetParticipantId && !targetUserId && !targetGuestId) {
      return NextResponse.json({ error: 'ต้องระบุผู้ร่วมบิล' }, { status: 400 });
    }

    // Older clients sent "pending" for a slip waiting to be looked at: it meant paid.
    const requested = body?.paymentStatus;
    if (requested !== 'paid' && requested !== 'unpaid' && requested !== 'pending') {
      return NextResponse.json({ error: 'สถานะการจ่ายไม่ถูกต้อง' }, { status: 400 });
    }

    await connectMongoDB();

    const billDoc = await Bill.findById(billId);
    if (!billDoc) {
      return NextResponse.json({ error: 'Bill not found' }, { status: 404 });
    }

    const ownerId = idOf(billDoc.createdBy);
    if (!ownerId || sessionUserId !== ownerId) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (billDoc.stage === 'draft') {
      return NextResponse.json(
        { error: 'บิลนี้ยังเป็นฉบับร่าง เปิดบิลก่อนจึงจะบันทึกการจ่ายได้' },
        { status: 409 },
      );
    }

    if (billDoc.tripId) return NextResponse.json({ error: TRIP_BILL_TEXT }, { status: 409 });

    const participants = billDoc.participants as unknown as ParticipantDoc[];

    const idx = participants.findIndex((p) => {
      if (targetParticipantId) return idOf(p._id) === targetParticipantId;
      if (targetGuestId) return idOf(p.guestId) === targetGuestId;
      return idOf(p.userId) === targetUserId;
    });

    if (idx === -1) {
      return NextResponse.json({ error: 'ไม่พบผู้ร่วมบิลคนนี้ในบิล' }, { status: 404 });
    }

    const target = participants[idx];
    const isTargetOwner = isOwnerRow(target, ownerId);
    const wasPaid = isParticipantPaid(target.paymentStatus);
    const wasCounted = paidAmountOf(target);
    const dueBefore = paidAndDue(target, isTargetOwner).due;

    const prevBillStatus = (billDoc.billStatus as BillStatus) ?? 'unpaid';

    // The owner paid the shop: their own row is always paid. The time of the
    // first payment stays: saving "paid" twice does not move it.
    if (requested === 'unpaid') markUnpaidByHand(target, isTargetOwner);
    else markPaidByHand(target, isTargetOwner);
    const isPaidNow = isParticipantPaid(target.paymentStatus);
    const due = paidAndDue(target, isTargetOwner).due;
    if (await reopensForDeleted([{ userId: target.userId, dueBefore, due }], ownerId)) {
      return NextResponse.json({ error: DELETED_OWES_TEXT }, { status: 409 });
    }

    billDoc.billStatus = computeBillStatus(participants, ownerId);
    billDoc.markModified('participants');
    if (!(await saveIfUnchanged(billDoc))) {
      return NextResponse.json({ error: BILL_CHANGED_TEXT }, { status: 409 });
    }
    // Setting back a person who was short changes no status, but it does change
    // what they owe.
    if (wasPaid !== isPaidNow || (!isPaidNow && wasCounted > 0)) {
      await recordAudit({
        actor: { kind: 'user', id: sessionUserId, email: sessionUser.email ?? null },
        action: isPaidNow ? 'PAYMENT_MARKED_PAID' : 'PAYMENT_MARKED_UNPAID',
        targetType: 'bill',
        targetId: billId,
        meta: { participant: target.name, amount: target.amount, byHand: true },
      });
    }

    const becamePaid = !wasPaid && isPaidNow;
    const notifyUserId = idOf(target.userId);

    if (becamePaid && notifyUserId && notifyUserId !== ownerId) {
      try {
        await notifyBillStatusChanged({
          billId,
          targetUserId: notifyUserId,
          actorUserId: sessionUserId,
          action: 'paid',
        });
      } catch (err) {
        console.error('⚠️ notifyBillStatusChanged failed:', err);
      }
    }

    if (prevBillStatus !== 'paid' && billDoc.billStatus === 'paid') {
      try {
        await notifyBillClosed({ billId });
      } catch (err) {
        console.error('⚠️ notifyBillClosed failed:', err);
      }
    }

    return NextResponse.json(
      {
        billId: String(billDoc._id),
        billStatus: billDoc.billStatus,
        participant: {
          _id: idOf(target._id),
          userId: idOf(target.userId),
          guestId: idOf(target.guestId),
          name: target.name,
          amount: target.amount,
          paymentStatus: target.paymentStatus,
          paidAt: target.paidAt ?? null,
        },
      },
      { status: 200 },
    );
  } catch (error) {
    console.error('❌ Error updating participant status:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
