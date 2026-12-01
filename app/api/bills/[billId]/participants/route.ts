import { NextRequest, NextResponse } from 'next/server';
import { getServerSession, DefaultUser } from 'next-auth';
import { authOptions } from '@/lib/authOptions';
import Bill from '@/models/bill';
import { connectMongoDB } from '@/lib/mongodb';

import { notifyBillStatusChanged, notifyBillClosed } from '@/lib/notify';

type PaymentStatus = 'unpaid' | 'pending' | 'paid';

interface SessionUserWithId extends DefaultUser {
  id: string;
}

interface UpdateParticipantBody {
  userId?: string;
  guestId?: string;
  paymentStatus: PaymentStatus;

  slipInfo?: {
    imageUrl?: string;
    publicId?: string;
    provider?: string;
    reference?: string;
    checkedAt?: string;
    verified?: boolean;
  };
}

interface ParticipantDoc {
  userId?: unknown;
  guestId?: unknown;
  kind?: 'user' | 'guest_placeholder' | 'guest';
  name: string;
  amount: number;
  paymentStatus?: PaymentStatus;
  slipInfo?: {
    imageUrl?: string;
    publicId?: string;
    provider?: string;
    reference?: string;
    checkedAt?: Date;
    verified?: boolean;
  };
  paidAt?: Date;
}

function toIdString(v: unknown): string {
  if (!v) return '';
  if (typeof v === 'string') return v;

  if (typeof v === 'object' && v !== null) {
    if ('_id' in v) {
      const idVal = (v as { _id?: unknown })._id;
      if (idVal) return String(idVal);
    }
    if ('toString' in v && typeof (v as { toString?: unknown }).toString === 'function') {
      return (v as { toString(): string }).toString();
    }
  }

  return '';
}

function computeBillStatus(
  participants: Array<{ userId?: unknown; paymentStatus?: PaymentStatus }>,
  createdById: string
): PaymentStatus {
  if (!participants || participants.length === 0) return 'unpaid';

  const others = participants.filter((p) => toIdString(p.userId) !== createdById);

  if (others.length === 0) return 'paid';

  const statuses = others.map((p) => p.paymentStatus ?? 'unpaid');

  if (statuses.every((s) => s === 'paid')) return 'paid';
  if (statuses.some((s) => s === 'pending' || s === 'paid')) return 'pending';
  return 'unpaid';
}



type RouteContext = { params: Promise<{ billId: string }> };

export async function PATCH(req: NextRequest, context: RouteContext) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const user = session.user as SessionUserWithId;
    const sessionUserId = user.id;

    const { billId } = await context.params;
    const body = (await req.json()) as UpdateParticipantBody;

    if (!body.userId && !body.guestId) {
      return NextResponse.json({ error: 'userId or guestId is required' }, { status: 400 });
    }

    if (!body.paymentStatus) {
      return NextResponse.json({ error: 'paymentStatus is required' }, { status: 400 });
    }

    await connectMongoDB();

    const billDoc = await Bill.findById(billId);
    if (!billDoc) {
      return NextResponse.json({ error: 'Bill not found' }, { status: 404 });
    }

    const ownerId = toIdString(billDoc.createdBy);
    if (!ownerId) {
      return NextResponse.json({ error: 'Bill ownerId missing' }, { status: 500 });
    }

    const isOwner = sessionUserId === ownerId;
    const isTargetUser = typeof body.userId === 'string' && body.userId.length > 0;
    const targetUserId = isTargetUser ? String(body.userId) : '';
    const targetGuestId = typeof body.guestId === 'string' && body.guestId.length > 0 ? String(body.guestId) : '';

    // Only the bill owner may set a payment status by hand (for example cash).
    // A participant pays through the slip check, which verifies the slip itself;
    // letting them call this would let anyone mark themselves, or a guest, paid.
    if (!isOwner) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const participants = billDoc.participants as unknown as ParticipantDoc[];

    const idx = participants.findIndex((p) => {
      if (targetGuestId) return toIdString(p.guestId) === targetGuestId;
      return toIdString(p.userId) === targetUserId;
    });

    if (idx === -1) {
      return NextResponse.json({ error: 'Participant not found in this bill' }, { status: 404 });
    }

    const prevBillStatus = (billDoc.billStatus as PaymentStatus) ?? 'unpaid';
    const prevStatus = (participants[idx].paymentStatus ?? 'unpaid') as PaymentStatus;
    const prevSlipUrl = participants[idx].slipInfo?.imageUrl ?? '';
    const incomingSlipUrl =
      typeof body.slipInfo?.imageUrl === 'string' ? body.slipInfo.imageUrl.trim() : '';

    const isTargetOwner = targetUserId !== '' && targetUserId === ownerId;

    const normalized: PaymentStatus = body.paymentStatus === 'pending' ? 'paid' : body.paymentStatus;
    const nextStatus: PaymentStatus = isTargetOwner ? 'paid' : normalized;

    participants[idx].paymentStatus = nextStatus;

    if (body.slipInfo) {
      participants[idx].slipInfo = {
        imageUrl: body.slipInfo.imageUrl ?? participants[idx].slipInfo?.imageUrl ?? '',
        publicId: body.slipInfo.publicId ?? participants[idx].slipInfo?.publicId,
        provider: body.slipInfo.provider ?? participants[idx].slipInfo?.provider ?? '',
        reference: body.slipInfo.reference ?? participants[idx].slipInfo?.reference ?? '',
        checkedAt: body.slipInfo.checkedAt
          ? new Date(body.slipInfo.checkedAt)
          : participants[idx].slipInfo?.checkedAt,
        verified:
          typeof body.slipInfo.verified === 'boolean'
            ? body.slipInfo.verified
            : participants[idx].slipInfo?.verified ?? false,
      };
    }

    if (nextStatus === 'paid') {
      participants[idx].paidAt = new Date();
    } else {
      participants[idx].paidAt = undefined;
    }

    billDoc.billStatus = computeBillStatus(participants, ownerId);
    billDoc.markModified('participants');

    const statusChanged = prevStatus !== nextStatus;
    const slipUploaded = incomingSlipUrl.length > 0 && incomingSlipUrl !== prevSlipUrl;

    const action: 'paid' | 'slip_uploaded' | null =
      slipUploaded ? 'slip_uploaded' : (statusChanged && nextStatus === 'paid' ? 'paid' : null);

    await billDoc.save();

    if (action && targetUserId) {
      try {
        await notifyBillStatusChanged({
          billId,
          targetUserId,
          actorUserId: sessionUserId,
          action,
        });
      } catch (err) {
        console.error('⚠️ notifyBillStatusChanged failed:', err);
      }
    }

    const nextBillStatus = (billDoc.billStatus as PaymentStatus) ?? 'unpaid';
    if (prevBillStatus !== 'paid' && nextBillStatus === 'paid') {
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
        participant: participants[idx],
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('❌ Error updating participant status:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}