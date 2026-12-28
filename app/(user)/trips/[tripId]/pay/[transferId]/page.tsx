'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { PayTo, type PayeeAccount } from '@/components/pay/PayTo';
import { SlipStep } from '@/components/pay/SlipStep';
import { Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Leader, Receipt, ShareStamp } from '@/components/ui/Receipt';
import { api, errorText } from '@/lib/client/api';
import { shrinkImage } from '@/lib/client/shrinkImage';

type PayView = { tripName: string; amount: number; paid: boolean; payee: PayeeAccount };

/** The reader's one Transfer of a trip: the receiver's QR, then the slip. */
export default function PayTransferPage({ params }: { params: Promise<{ tripId: string; transferId: string }> }) {
  const { tripId, transferId } = use(params);
  const path = `/api/trips/${tripId}/transfers/${transferId}`;
  const { toast } = useFeedback();
  const [view, setView] = useState<PayView | null>(null);
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [checking, setChecking] = useState(false);
  const [refusal, setRefusal] = useState('');
  const [justPaid, setJustPaid] = useState(false);

  const read = useCallback(async () => {
    try {
      setView(await api<PayView>(path));
    } catch (e) {
      setView(null);
      setError(errorText(e));
    }
  }, [path]);
  useEffect(() => {
    void read();
  }, [read]);

  const back = (
    <Link href={`/trips/${tripId}`} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
      กลับไปที่ทริป
    </Link>
  );
  if (!view) {
    return (
      <main className="mx-auto max-w-lg px-4 py-10">
        {error ? (
          <>
            {back}
            <p className="note note-error mt-3">{refusal || error}</p>
          </>
        ) : (
          <Spinner label="กำลังโหลด" />
        )}
      </main>
    );
  }

  const submit = async () => {
    if (!file) return;
    setChecking(true);
    setRefusal('');
    try {
      const form = new FormData();
      form.append('file', await shrinkImage(file));
      await api(`${path}/slip`, { method: 'POST', form });
      setJustPaid(true);
    } catch (e) {
      setRefusal(errorText(e));
    }
    // The trip may have been opened again, or the receiver may have confirmed.
    await read();
    setChecking(false);
  };

  const { payee } = view;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.ok(`คัดลอก${what}แล้ว`);
    } catch {
      toast.error(`คัดลอก${what}ไม่ได้ กรุณาจดเอง`);
    }
  };

  return (
    <main className="mx-auto max-w-5xl px-4 pt-3">
      {back}
      <div className="mt-2 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
        <Receipt>
          <div className="px-5 pb-3 pt-5">
            <p className="text-sm text-ink-soft">โอนให้ {payee.name}</p>
            <h1 className="mb-4 text-xl font-bold text-ink wrap-anywhere">{view.tripName}</h1>
            <Leader label="หักลบทุกบิลแล้ว" amount={view.amount} strong />
            <div className="mt-3 flex justify-end">
              <ShareStamp paid={view.paid} fresh={justPaid} />
            </div>
          </div>
        </Receipt>
        <div className="space-y-5">
          {view.paid ? (
            <section className="panel p-5">
              <h2 className="text-lg font-bold text-ink">{justPaid ? 'โอนเรียบร้อย' : 'คุณโอนรายการนี้แล้ว'}</h2>
              <p className="mt-1 text-ink-soft">{justPaid ? `สลิปผ่านการตรวจแล้ว และแจ้ง ${payee.name} ให้แล้ว` : 'ไม่ต้องทำอะไรเพิ่ม'}</p>
              <Link href={`/trips/${tripId}`} className="btn btn-quiet mt-4">
                ดูทริป
              </Link>
            </section>
          ) : payee.promptPayPhone || payee.bankAccountNumber ? (
            <>
              <PayTo payee={payee} role="ผู้รับ" total={view.amount} fileName={view.tripName} onCopy={(text, what) => void copy(text, what)} />
              <SlipStep
                file={file}
                onFile={(next) => {
                  setFile(next);
                  setRefusal('');
                }}
                checking={checking}
                canSubmit={file !== null && !checking}
                refusal={
                  refusal ? (
                    <p className="note note-error" role="alert">
                      {refusal}
                    </p>
                  ) : null
                }
                onSubmit={() => void submit()}
              />
            </>
          ) : (
            <div className="note note-warn">
              {payee.name} ยังไม่ได้ตั้งบัญชีรับเงิน ถามเลขบัญชีแล้วโอนให้เขาโดยตรง จากนั้นให้เขากด &ldquo;ได้รับเงินแล้ว&rdquo; ในทริป
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
