'use client';

import { useEffect, useState } from 'react';
import { ArrowDownTrayIcon, ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import { StepTitle } from '@/components/pay/StepTitle';
import { Spinner } from '@/components/ui/Bits';
import { formatAmount } from '@/lib/money';

export type PayeeAccount = {
  name?: string;
  bank?: string;
  promptPayPhone?: string;
  bankAccountNumber?: string;
};

type GeneratePayloadFn = (target: string, opts?: { amount?: number }) => string;
type ToDataURLFn = (text: string, options?: Record<string, unknown>) => Promise<string>;

const digitsOnly = (s?: string) => (s ?? '').replace(/\D/g, '');

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function pickGeneratePayload(mod: unknown): GeneratePayloadFn {
  if (typeof mod === 'function') return mod as GeneratePayloadFn;
  if (!isRecord(mod)) throw new Error('promptpay-qr: invalid module shape');
  if (typeof mod['default'] === 'function') return mod['default'] as GeneratePayloadFn;
  if (typeof mod['generatePayload'] === 'function') return mod['generatePayload'] as GeneratePayloadFn;
  throw new Error('promptpay-qr: generatePayload not found');
}

function pickToDataURL(mod: unknown): ToDataURLFn {
  if (isRecord(mod) && typeof mod['toDataURL'] === 'function') return mod['toDataURL'] as ToDataURLFn;
  if (isRecord(mod) && isRecord(mod['default']) && typeof mod['default']['toDataURL'] === 'function') {
    return mod['default']['toDataURL'] as ToDataURLFn;
  }
  throw new Error('qrcode: toDataURL not found');
}

/** "0812345678" → "081-234-5678", easier to check against a banking app. */
function formatPhone(phone: string): string {
  const d = digitsOnly(phone);
  return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : phone;
}

/** Step 1 of paying: the PromptPay QR that carries the sum, and the account number. */
export function PayTo({
  payee,
  role,
  total,
  fileName,
  onCopy,
}: {
  payee: PayeeAccount | null;
  /** What the payee is called in the messages. */
  role: string;
  total: number;
  /** Names the saved picture of the QR. */
  fileName: string;
  onCopy: (text: string, what: string) => void;
}) {
  const [qr, setQr] = useState<{ url: string; carries: string } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  // The PromptPay QR for the amount to send. It is shown only while it carries
  // the number and the amount on the page: drawing a new one takes a moment.
  const phone = digitsOnly(payee?.promptPayPhone);
  const qrShouldCarry = `${phone}:${total}`;
  const qrDataUrl = qr?.carries === qrShouldCarry ? qr.url : null;
  useEffect(() => {
    let alive = true;
    (async () => {
      setQrError(null);
      if (phone.length !== 10) {
        setQr(null);
        if (payee?.promptPayPhone) setQrError(`เบอร์พร้อมเพย์ของ${role}ไม่ถูกต้อง โอนผ่านเลขบัญชีแทน`);
        return;
      }
      try {
        const [ppMod, qrMod] = await Promise.all([import('promptpay-qr'), import('qrcode')]);
        const payload = pickGeneratePayload(ppMod)(phone, total > 0 ? { amount: total } : undefined);
        const url = await pickToDataURL(qrMod)(payload, { width: 360, margin: 1, color: { dark: '#16233b' } });
        if (alive) setQr({ url, carries: qrShouldCarry });
      } catch {
        if (alive) {
          setQr(null);
          setQrError('สร้าง QR ไม่สำเร็จ โอนผ่านเลขบัญชีแทน');
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [payee?.promptPayPhone, phone, total, qrShouldCarry, role]);

  async function saveQr() {
    if (!qrDataUrl) return;
    const name = `promptpay-${fileName}.png`.replace(/[\\/:*?"<>|\s]+/g, '-');
    const blob = await (await fetch(qrDataUrl)).blob();
    const qrFile = new File([blob], name, { type: 'image/png' });
    // On a phone: the share sheet, so the QR goes straight into the banking app's gallery.
    if (navigator.share && navigator.canShare?.({ files: [qrFile] })) {
      try {
        await navigator.share({ files: [qrFile], title: 'QR พร้อมเพย์' });
        return;
      } catch {
        // cancelled: fall back to a download
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const hasPromptPay = phone.length === 10;

  return (
    <section className="panel p-5" aria-labelledby="step-1">
      <StepTitle n={1}>
        <span id="step-1">โอน {formatAmount(total)} บาท</span>
      </StepTitle>

      {hasPromptPay && qr ? (
        <div className="mt-4 grid items-center gap-5 sm:grid-cols-[auto_minmax(0,1fr)]">
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt={`QR พร้อมเพย์ จ่าย ${formatAmount(total)} บาท ให้ ${payee?.name || role}`}
              className="mx-auto h-56 w-56 rounded-lg border border-line bg-white p-2"
            />
          ) : (
            <div className="mx-auto h-56 w-56 rounded-lg border border-line bg-white" aria-hidden="true" />
          )}
          <div>
            <p className="text-ink-soft">สแกนด้วยแอปธนาคาร ยอดเงินใส่ไว้ให้แล้ว</p>
            <p className="mt-2 text-sm text-ink-soft">
              พร้อมเพย์ <span className="amount font-semibold text-ink">{formatPhone(payee?.promptPayPhone ?? '')}</span>
            </p>
            <button type="button" className="btn btn-ink mt-4 w-full sm:w-auto" disabled={!qrDataUrl} onClick={() => void saveQr()}>
              <ArrowDownTrayIcon className="h-5 w-5" aria-hidden="true" />
              บันทึก QR ไปจ่ายในแอป
            </button>
          </div>
        </div>
      ) : hasPromptPay && !qrError ? (
        <div className="py-6">
          <Spinner label="กำลังสร้าง QR" />
        </div>
      ) : null}

      {qrError ? <p className="note note-warn mt-4">{qrError}</p> : null}

      {payee?.bankAccountNumber ? (
        <div className={hasPromptPay && qr ? 'mt-5 border-t border-line-soft pt-4' : 'mt-4'}>
          <p className="text-sm text-ink-soft">{hasPromptPay ? 'หรือโอนเข้าบัญชี' : 'โอนเข้าบัญชี'}</p>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-0">
              <p className="font-semibold text-ink">{payee.bank || 'ธนาคาร'}</p>
              <p className="amount text-xl font-bold tracking-wide text-ink">{payee.bankAccountNumber}</p>
              <p className="text-sm text-ink-soft">ชื่อบัญชี {payee.name}</p>
            </div>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => onCopy(payee.bankAccountNumber ?? '', 'เลขบัญชี')}
            >
              <ClipboardDocumentIcon className="h-5 w-5" aria-hidden="true" />
              คัดลอกเลขบัญชี
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
