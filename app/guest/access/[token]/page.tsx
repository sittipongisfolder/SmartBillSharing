import { connectMongoDB } from '@/lib/mongodb';
import GuestAccessLink from '@/models/guestAccessLink';
import Bill from '@/models/bill';
import { hashToken } from '@/lib/tokens';
import GuestFrame from '@/app/components/GuestFrame';
import { ChargeLines, Leader, PaidSoFar, Receipt, ShareStamp } from '@/components/ui/Receipt';
import { isParticipantPaid } from '@/lib/billStatus';
import { receiptLines, type ShownChargeLine } from '@/lib/chargeView';
import { splitTypeLabel } from '@/lib/labels';
import { shareMoney } from '@/lib/shareMoney';
import GuestAccessClient from './GuestAccessClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ParticipantLike = {
  kind?: 'user' | 'guest_placeholder' | 'guest';
  guestId?: unknown;
  name?: string;
  amount?: number;
  paidAmount?: number;
  paymentStatus?: string;
};

function Unavailable({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <GuestFrame>
      <div className="panel p-5">
        <h1 className="text-xl font-bold text-ink">{title}</h1>
        <p className="mt-2 text-ink-soft">{children}</p>
      </div>
    </GuestFrame>
  );
}

export default async function GuestAccessPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ inviteToken?: string }>;
}) {
  const { token: rawTokenParam } = await params;
  const { inviteToken } = await searchParams;
  const rawToken = String(rawTokenParam ?? '').trim();
  const rawInviteToken = String(inviteToken ?? '').trim();

  await connectMongoDB();

  const accessLink = rawToken
    ? await GuestAccessLink.findOne({
        tokenHash: hashToken(rawToken),
        isActive: true,
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
      }).lean<{ guestId: unknown; billId: unknown } | null>()
    : null;

  if (!accessLink) {
    return (
      <Unavailable title="ลิงก์นี้ใช้ไม่ได้แล้ว">
        ลิงก์อาจหมดอายุ หรือมีลิงก์ใหม่กว่ามาแทน เปิดลิงก์เชิญจากเจ้าของบิลอีกครั้งเพื่อกลับเข้ามา
      </Unavailable>
    );
  }

  const bill = await Bill.findById(accessLink.billId).lean<{
    _id: unknown;
    title: string;
    totalPrice: number;
    items?: Array<{ price: number }>;
    chargeLines?: ShownChargeLine[];
    splitType: string;
    stage?: 'draft' | 'active';
    participants: ParticipantLike[];
  } | null>();

  if (!bill) {
    return <Unavailable title="ไม่พบบิลนี้">บิลอาจถูกลบ หรือฉบับร่างหมดอายุก่อนเจ้าของบิลเปิดบิล</Unavailable>;
  }

  const guestId = String(accessLink.guestId ?? '');
  const me = (bill.participants ?? []).find((p) => p.kind === 'guest' && String(p.guestId ?? '') === guestId);

  if (!me) {
    return <Unavailable title="คุณไม่ได้อยู่ในบิลนี้แล้ว">เจ้าของบิลอาจนำชื่อของคุณออกจากบิล</Unavailable>;
  }

  const billStage = bill.stage === 'draft' ? 'draft' : 'active';
  const paid = isParticipantPaid(me.paymentStatus);
  const share = Number(me.amount) || 0;
  const charges = receiptLines(bill);

  return (
    <GuestFrame>
      <p className="text-ink-soft">สวัสดี {me.name}</p>
      <Receipt className="mt-3">
        <div className="px-5 pb-3 pt-5">
          <h1 className="text-xl font-bold text-ink break-words">{bill.title}</h1>
          <p className="text-sm text-ink-soft">{splitTypeLabel(bill.splitType)}</p>
          <div className="mt-4 space-y-2">
            {charges ? (
              <>
                <Leader label="รวมรายการ" amount={charges.itemsTotal} muted />
                <ChargeLines lines={charges.lines} />
                <hr className="perforation" />
              </>
            ) : null}
            <Leader label="ยอดรวมทั้งบิล" amount={Number(bill.totalPrice) || 0} muted />
            <Leader
              label="ยอดของคุณ"
              amount={billStage === 'draft' ? <span className="text-ink-soft">รอเจ้าของบิล</span> : share}
              strong
            />
            {billStage === 'active' ? <PaidSoFar money={shareMoney(me)} className="text-right" /> : null}
          </div>
          {billStage === 'active' ? (
            <div className="mt-3 flex justify-end">
              <ShareStamp paid={paid} amount={share} />
            </div>
          ) : null}
        </div>
      </Receipt>

      <GuestAccessClient
        rawToken={rawToken}
        billStage={billStage}
        paid={paid}
        share={share}
        inviteToken={rawInviteToken || undefined}
      />
    </GuestFrame>
  );
}
