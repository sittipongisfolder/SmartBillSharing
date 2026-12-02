import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/authOptions';
import Bill from '@/models/bill';
import { connectMongoDB } from '@/lib/mongodb';
import { idOf } from '@/lib/billAccess';
import { computeBillStatus, isParticipantPaid, type BillStatus } from '@/lib/billStatus';
import { isObjectIdString } from '@/lib/validation';
import { notifyBillStatusChanged, notifyBillClosed } from '@/lib/notify';
import { recordAudit } from '@/lib/audit';

type ParticipantStatus = 'unpaid' | 'paid';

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
  paymentStatus?: string;
  paidAt?: Date;
}

type RouteContext = { params: Promise<{ billId: string }> };

// The bill owner sets a payment status by hand, for example when someone paid
// in cash. A participant pays through the slip check, which verifies the slip
// itself; letting them call this would let anyone mark themselves paid.
export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    const sessionUserId = (session?.user as { id?: string } | undefined)?.id ?? '';
    if (!sessionUserId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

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
    const isTargetOwner = idOf(target.userId) === ownerId;
    const wasPaid = isParticipantPaid(target.paymentStatus);

    // The owner paid the shop: their own row is always paid.
    const nextStatus: ParticipantStatus = isTargetOwner || requested !== 'unpaid' ? 'paid' : 'unpaid';

    const prevBillStatus = (billDoc.billStatus as BillStatus) ?? 'unpaid';

    target.paymentStatus = nextStatus;
    if (nextStatus === 'paid') {
      // The time of the first payment stays: saving "paid" twice must not move it.
      if (!wasPaid || !target.paidAt) target.paidAt = new Date();
    } else {
      target.paidAt = undefined;
    }

    billDoc.billStatus = computeBillStatus(participants, ownerId);
    billDoc.markModified('participants');
    await billDoc.save();
    if (wasPaid !== (nextStatus === 'paid')) {
      await recordAudit({
        actor: { kind: 'user', id: sessionUserId, email: session?.user?.email ?? null },
        action: nextStatus === 'paid' ? 'PAYMENT_MARKED_PAID' : 'PAYMENT_MARKED_UNPAID',
        targetType: 'bill',
        targetId: billId,
        meta: { participant: target.name, amount: target.amount, byHand: true },
      });
    }

    const becamePaid = !wasPaid && nextStatus === 'paid';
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
          paymentStatus: nextStatus,
          paidAt: target.paidAt ?? null,
        },
      },
      { status: 200 },
    );
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'VersionError') {
      return NextResponse.json(
        { error: 'บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาลองอีกครั้ง' },
        { status: 409 },
      );
    }
    console.error('❌ Error updating participant status:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
