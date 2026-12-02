import { notFound, redirect } from 'next/navigation';
import { connectMongoDB } from '@/lib/mongodb';
import Invite from '@/models/invite';
import Bill from '@/models/bill';
import { getInviteIdFromPublicToken, hashToken } from '@/lib/tokens';
import { issueAccessLink } from '@/lib/guestAccess';
import { isObjectIdString } from '@/lib/validation';
import GuestFrame from '@/app/components/GuestFrame';
import { Leader, Receipt } from '@/components/ui/Receipt';
import JoinForm from './JoinForm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function Ended({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <GuestFrame>
      <div className="panel p-5">
        <h1 className="text-xl font-bold text-ink">{title}</h1>
        <p className="mt-2 text-ink-soft">{children}</p>
      </div>
    </GuestFrame>
  );
}

export default async function InviteJoinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token: rawToken } = await params;

  await connectMongoDB();
  const inviteId = getInviteIdFromPublicToken(rawToken);
  const stillValid = { revoked: false, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] };

  const invite =
    inviteId && isObjectIdString(inviteId)
      ? await Invite.findOne({ _id: inviteId, ...stillValid }).lean()
      : await Invite.findOne({ tokenHash: hashToken(rawToken), ...stillValid }).lean();

  if (!invite) {
    return (
      <Ended title="ลิงก์เชิญนี้ใช้ไม่ได้">
        ลิงก์อาจหมดอายุหรือถูกยกเลิกแล้ว ขอลิงก์ใหม่จากคนที่ส่งมาให้
      </Ended>
    );
  }

  const bill = await Bill.findById(invite.billId).lean();
  if (!bill) notFound();

  const participantId = String(invite.participantId ?? '');
  const participants = Array.isArray(bill.participants) ? bill.participants : [];
  const slot = participants.find((p) => String(p?._id ?? '') === participantId);
  const guestIdFromInvite = String(invite.guestId ?? '');

  // The guest who joined through this invite, found by their own id only.
  const joined =
    (slot?.kind === 'guest' && slot.guestId ? slot : null) ||
    (guestIdFromInvite ? participants.find((p) => p?.kind === 'guest' && String(p?.guestId ?? '') === guestIdFromInvite) : null) ||
    null;

  if (joined?.paymentStatus === 'paid') {
    return <Ended title="จ่ายเรียบร้อยแล้ว">รายการของ {joined.name} ในบิลนี้จ่ายครบแล้ว ลิงก์นี้จึงไม่ต้องใช้อีก</Ended>;
  }

  if (joined?.guestId) {
    const rawAccessToken = await issueAccessLink(joined.guestId, bill._id);
    const query = `inviteToken=${encodeURIComponent(rawToken)}`;
    redirect(
      bill.stage === 'active'
        ? `/guest/access/${rawAccessToken}/pay?${query}`
        : `/guest/access/${rawAccessToken}?${query}`,
    );
  }

  if (!slot) {
    return <Ended title="ช่องนี้ไม่มีแล้ว">เจ้าของบิลนำช่องนี้ออกจากบิลแล้ว</Ended>;
  }

  if (bill.stage !== 'draft') {
    return (
      <Ended title="บิลนี้เปิดไปแล้ว">
        เจ้าของบิลเปิดบิลไปแล้วโดยไม่มีช่องนี้ ถ้าคุณต้องร่วมจ่าย บอกเจ้าของบิลให้เพิ่มคุณในบิลใหม่
      </Ended>
    );
  }

  return (
    <GuestFrame>
      <p className="text-ink-soft">คุณได้รับเชิญให้ร่วมจ่ายบิล</p>
      <Receipt className="mt-3">
        <div className="px-5 pb-3 pt-5">
          <h1 className="text-xl font-bold text-ink break-words">{bill.title}</h1>
          <div className="mt-3">
            <Leader label="ยอดรวมทั้งบิล" amount={Number(bill.totalPrice) || 0} strong />
          </div>
          <p className="mt-2 text-sm text-ink-soft">ยอดของคุณจะขึ้นหลังเจ้าของบิลแบ่งยอดเสร็จ</p>
        </div>
      </Receipt>
      <JoinForm token={rawToken} />
    </GuestFrame>
  );
}
