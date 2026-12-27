import { NextRequest, NextResponse } from 'next/server';
import mongoose from 'mongoose';

import { connectMongoDB } from '@/lib/mongodb';
import Bill from '@/models/bill';
import GuestAccessLink from '@/models/guestAccessLink';
import User from '@/models/user';
import type { StoredChargeLine, StoredParts } from '@/lib/billCharges';
import { computeBillStatus, isOwnerRow, paidAndDue } from '@/lib/billStatus';
import { hashToken } from '@/lib/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ObjectIdLike = mongoose.Types.ObjectId | string | null | undefined;
type PaymentStatus = 'unpaid' | 'paid';
type BillStatus = 'unpaid' | 'pending' | 'paid';

// What a guest needs to pay the owner. The owner's email is not part of it.
type BillOwner = {
  _id?: ObjectIdLike;
  name?: string;
  bank?: string;
  bankAccountNumber?: string;
  promptPayPhone?: string;
};

type SlipInfo = {
  imageUrl?: string;
  publicId?: string;
  provider?: 'slipok';
  reference?: string;
  checkedAt?: Date | string;
  verified?: boolean;
};

type BillParticipant = {
  _id?: ObjectIdLike;
  kind?: 'user' | 'guest_placeholder' | 'guest';
  userId?: ObjectIdLike | { _id?: ObjectIdLike };
  guestId?: ObjectIdLike;
  name: string;
  amount: number;
  parts?: StoredParts;
  paidAmount?: number;
  paymentStatus?: PaymentStatus;
  slipInfo?: SlipInfo;
};

type BillLean = {
  _id: ObjectIdLike;
  title: string;
  billStatus?: BillStatus;
  createdAt?: Date;
  updatedAt?: Date;
  createdBy?: BillOwner | ObjectIdLike;
  stage?: 'draft' | 'active';
  totalPrice?: number;
  splitType?: string;
  chargeLines?: StoredChargeLine[];
  participants: BillParticipant[];
};

type GuestAccessLinkLean = {
  _id?: ObjectIdLike;
  guestId: ObjectIdLike;
  billId: ObjectIdLike;
  tokenHash: string;
  tokenLast4?: string;
  isActive?: boolean;
  expiresAt?: Date | null;
  createdAt?: Date;
  lastUsedAt?: Date | null;
};

function toIdString(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (value instanceof mongoose.Types.ObjectId) return value.toString();

  if (typeof value === 'object' && value !== null && '_id' in value) {
    return toIdString((value as { _id?: unknown })._id);
  }

  return '';
}


async function resolveOwner(createdBy: BillLean['createdBy']): Promise<BillOwner | null> {
  if (!createdBy) return null;

  if (typeof createdBy === 'object' && createdBy !== null) {
    const maybeOwner = createdBy as BillOwner;

    if (
      maybeOwner.name ||
      maybeOwner.bank ||
      maybeOwner.bankAccountNumber ||
      maybeOwner.promptPayPhone
    ) {
      return {
        _id: maybeOwner._id,
        name: maybeOwner.name ?? '',
        bank: maybeOwner.bank ?? '',
        bankAccountNumber: maybeOwner.bankAccountNumber ?? '',
        promptPayPhone: maybeOwner.promptPayPhone ?? '',
      };
    }
  }

  const ownerId = toIdString(createdBy);
  if (!ownerId) return null;

  const owner = (await User.findById(ownerId)
    .select('name bank bankAccountNumber promptPayPhone')
    .lean()) as BillOwner | null;

  if (!owner) return null;

  return {
    _id: owner._id,
    name: owner.name ?? '',
    bank: owner.bank ?? '',
    bankAccountNumber: owner.bankAccountNumber ?? '',
    promptPayPhone: owner.promptPayPhone ?? '',
  };
}

/** The guest's own row, found by the guest's id: a name could be another guest's. */
function findParticipantIndexForGuest(participants: BillParticipant[], guestId: ObjectIdLike): number {
  const guestIdStr = toIdString(guestId);
  if (!guestIdStr) return -1;
  return participants.findIndex((participant) => toIdString(participant.guestId) === guestIdStr);
}

function errorJson(message: string, status: number) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const rawToken = token?.trim();

    if (!rawToken) {
      return errorJson('ลิงก์ไม่ถูกต้อง', 400);
    }

    await connectMongoDB();

    const tokenHash = hashToken(rawToken);

    const access = (await GuestAccessLink.findOne({
      tokenHash,
      isActive: true,
    }).lean()) as GuestAccessLinkLean | null;

    if (!access) {
      return errorJson('ลิงก์นี้ใช้ไม่ได้แล้ว กรุณาเปิดลิงก์เชิญจากเจ้าของบิลอีกครั้ง', 404);
    }

    if (access.expiresAt && access.expiresAt.getTime() < Date.now()) {
      return errorJson('ลิงก์นี้หมดอายุแล้ว กรุณาเปิดลิงก์เชิญจากเจ้าของบิลอีกครั้ง', 403);
    }

    const bill = (await Bill.findById(access.billId).lean()) as BillLean | null;

    if (!bill) {
      return errorJson('ไม่พบบิลนี้ อาจถูกลบหรือฉบับร่างหมดอายุแล้ว', 404);
    }

    const participantIndex = findParticipantIndexForGuest(bill.participants, access.guestId);

    if (participantIndex < 0) {
      return errorJson('คุณไม่ได้อยู่ในบิลนี้แล้ว เจ้าของบิลอาจนำชื่อของคุณออก', 403);
    }

    const me = bill.participants[participantIndex];
    const owner = await resolveOwner(bill.createdBy);
    const billStatus = bill.billStatus ?? computeBillStatus(bill.participants, bill.createdBy);

    await GuestAccessLink.updateOne(
      { _id: access._id },
      { $set: { lastUsedAt: new Date() } },
    );

    return NextResponse.json({
      ok: true,
      bill: {
        _id: toIdString(bill._id),
        title: bill.title,
        billStatus,
        // A draft's amounts can still change: the pay page tells the guest to wait.
        stage: bill.stage === 'draft' ? 'draft' : 'active',
        totalPrice: Number(bill.totalPrice ?? 0),
        splitType: bill.splitType ?? '',
        chargeLines: bill.chargeLines,
        createdAt: bill.createdAt ?? null,
        updatedAt: bill.updatedAt ?? null,
        createdBy: owner,
        participants: bill.participants.map((participant, index) => ({
          _id: toIdString(participant._id),
          kind: participant.kind ?? (toIdString(participant.guestId) ? 'guest' : 'user'),
          userId: toIdString(participant.userId),
          guestId: toIdString(participant.guestId),
          name: participant.name,
          amount: Number(participant.amount ?? 0),
          paymentStatus: participant.paymentStatus ?? 'unpaid',
          ...paidAndDue(participant, isOwnerRow(participant, bill.createdBy)),
          // A guest sees only their own slip, as a registered participant does.
          slipInfo: index === participantIndex ? participant.slipInfo ?? null : null,
          canUploadSlip: index === participantIndex && participant.paymentStatus !== 'paid',
        })),
      },

      guest: {
        guestId: toIdString(me.guestId || access.guestId),
        name: me.name,
        amount: Number(me.amount ?? 0),
        // The parts of their own Share; everyone else on the bill is one amount.
        parts: me.parts,
        paymentStatus: me.paymentStatus ?? 'unpaid',
        ...paidAndDue(me, false),
        slipInfo: me.slipInfo ?? null,
      },

      me: {
        participantIndex,
        participantId: toIdString(me._id),
        guestId: toIdString(me.guestId),
        name: me.name,
        amount: Number(me.amount ?? 0),
        paymentStatus: me.paymentStatus ?? 'unpaid',
        ...paidAndDue(me, false),
        slipInfo: me.slipInfo ?? null,
      },

      guestAccess: {
        token: rawToken,
        tokenLast4: access.tokenLast4 ?? rawToken.slice(-4),
        expiresAt: access.expiresAt ?? null,
        lastUsedAt: new Date(),
      },
    });
  } catch (error) {
    console.error('GET /api/guest/access/[token]/bill error:', error);
    return errorJson('โหลดบิลไม่สำเร็จ กรุณาลองอีกครั้ง', 500);
  }
}