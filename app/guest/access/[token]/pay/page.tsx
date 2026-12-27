import { connectMongoDB } from '@/lib/mongodb';
import GuestAccessLink from '@/models/guestAccessLink';
import { hashToken } from '@/lib/tokens';
import PaySlipClient from '@/app/(user)/bills/[billId]/pay/PaySlipClient';
import GuestFrame, { GuestHeader } from '@/app/components/GuestFrame';

export const dynamic = 'force-dynamic';

export default async function GuestPayPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  await connectMongoDB();

  const access = await GuestAccessLink.findOne({
    tokenHash: hashToken(token),
    isActive: true,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  })
    .select('billId')
    .lean();

  if (!access) {
    return (
      <GuestFrame>
        <div className="panel p-5">
          <h1 className="text-xl font-bold text-ink">ลิงก์นี้ใช้ไม่ได้แล้ว</h1>
          <p className="mt-2 text-ink-soft">
            ลิงก์อาจหมดอายุ หรือมีลิงก์ใหม่กว่ามาแทน เปิดลิงก์เชิญจากเจ้าของบิลอีกครั้งเพื่อกลับเข้ามา
          </p>
        </div>
      </GuestFrame>
    );
  }

  return (
    <>
      <GuestHeader />
      <PaySlipClient billId={String(access.billId)} forcedGuestAccessToken={token} />
    </>
  );
}
