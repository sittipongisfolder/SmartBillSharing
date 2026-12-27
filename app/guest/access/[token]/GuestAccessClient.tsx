'use client';

import Link from 'next/link';
import { useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import { useFeedback } from '@/components/ui/Feedback';
import { isZeroShare } from '@/lib/billStatus';

type Props = {
  rawToken: string;
  billStage: 'draft' | 'active';
  paid: boolean;
  /** The Guest's own share, in baht. */
  share: number;
  inviteToken?: string;
};

/** While the bill is a draft, the page looks again this often for the owner to open it. */
const DRAFT_REFRESH_MS = 10_000;

export default function GuestAccessClient({ rawToken, billStage, paid, share, inviteToken }: Props) {
  const router = useRouter();
  const { toast } = useFeedback();

  const payUrl = useMemo(() => {
    const base = `/guest/access/${encodeURIComponent(rawToken)}/pay`;
    return inviteToken ? `${base}?inviteToken=${encodeURIComponent(inviteToken)}` : base;
  }, [inviteToken, rawToken]);

  // A draft: wait for the owner, looking again while the page is in view.
  useEffect(() => {
    if (billStage !== 'draft') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, DRAFT_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [billStage, router]);

  const copyLink = async () => {
    const link = inviteToken ? `${window.location.origin}/i/${encodeURIComponent(inviteToken)}` : window.location.href;
    try {
      await navigator.clipboard.writeText(link);
      toast.ok('คัดลอกลิงก์แล้ว');
    } catch {
      toast.error('คัดลอกลิงก์ไม่ได้ กรุณาบุ๊กมาร์กหน้านี้ไว้แทน');
    }
  };

  return (
    <div className="mt-5 space-y-4">
      {billStage === 'draft' ? (
        <div className="note note-warn">
          <p className="font-semibold">รอเจ้าของบิลแบ่งยอด</p>
          <p className="mt-1">ยังไม่ต้องโอน เมื่อเจ้าของบิลเปิดบิล หน้านี้จะขึ้นยอดของคุณและปุ่มจ่ายเอง</p>
        </div>
      ) : paid ? (
        <p className="note note-ok">คุณจ่ายบิลนี้แล้ว ไม่ต้องทำอะไรเพิ่ม</p>
      ) : isZeroShare(share) ? (
        <p className="note note-ok">คุณไม่มียอดที่ต้องจ่ายในบิลนี้ ไม่ต้องทำอะไรเพิ่ม</p>
      ) : (
        <Link href={payUrl} className="btn btn-primary btn-block">
          จ่ายส่วนของฉัน
        </Link>
      )}

      <div className="panel p-4">
        <p className="font-semibold text-ink">เก็บลิงก์นี้ไว้</p>
        <p className="mt-1 text-sm text-ink-soft">คุณไม่ได้สมัครสมาชิก ลิงก์นี้คือทางกลับมาที่บิลนี้</p>
        <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => void copyLink()}>
          <ClipboardDocumentIcon className="h-5 w-5" aria-hidden="true" />
          คัดลอกลิงก์
        </button>
      </div>
    </div>
  );
}
