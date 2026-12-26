'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useSearchParams } from 'next/navigation';
import { ArrowDownTrayIcon, CameraIcon, ClipboardDocumentIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Spinner } from '@/components/ui/Bits';
import { Leader, Receipt, ShareBreakdown, ShareStamp } from '@/components/ui/Receipt';
import { useFeedback } from '@/components/ui/Feedback';
import { isParticipantPaid } from '@/lib/billStatus';
import type { OwnShare, ShownChargeLine } from '@/lib/chargeView';
import { addSatang, formatAmount, fromSatang, normalizeMoneyText, toSatang } from '@/lib/money';
import { shareMoney } from '@/lib/shareMoney';
import { shrinkImage } from '@/lib/client/shrinkImage';
import { payStep, refusalNeedsReload } from './payStep';

type Owner = {
  name?: string;
  bank?: string;
  promptPayPhone?: string;
  bankAccountNumber?: string;
};

type Participant = {
  kind?: 'user' | 'guest_placeholder' | 'guest';
  userId?: string | { _id: string };
  name?: string;
  amount?: number;
  /** Read from the reader's own row only. The answer to the bill's Owner holds everyone's. */
  parts?: OwnShare['parts'];
  paidAmount?: number;
  paymentStatus?: string;
};

type BillDoc = {
  _id: string;
  title: string;
  stage?: string;
  createdBy: Owner | string;
  participants: Participant[];
  chargeLines?: ShownChargeLine[];
};

type SlipResult =
  | { ok: true; message: string; updatedParticipant: { paymentStatus: 'unpaid' | 'paid' } }
  // `counted`: the money was counted, and a part is still due.
  | { ok: false; message: string; counted?: true };

type GuestAccessBill =
  | { ok: true; bill: BillDoc; guest: Participant }
  | { ok: false; error: string };

/** The bill as the page shows it: the payer's own row and whom to pay. */
type PayBill = {
  title: string;
  isDraft: boolean;
  owner: Owner | null;
  viewerName: string;
  notOnBill: boolean;
  mine: Participant;
  chargeLines?: ShownChargeLine[];
};

const NOTHING_LOADED: PayBill = { title: '', isDraft: false, owner: null, viewerName: '', notOnBill: false, mine: {} };

type GeneratePayloadFn = (target: string, opts?: { amount?: number }) => string;
type ToDataURLFn = (text: string, options?: Record<string, unknown>) => Promise<string>;

const digitsOnly = (s?: string) => (s ?? '').replace(/\D/g, '');

function getUserId(v: Participant['userId']) {
  if (!v) return '';
  return typeof v === 'string' ? v : v._id;
}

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


function StepTitle({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 text-lg font-bold text-ink">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink font-display text-sm text-white">
        {n}
      </span>
      {children}
    </h2>
  );
}

export default function PaySlipClient({
  billId,
  forcedGuestAccessToken,
}: {
  billId: string;
  forcedGuestAccessToken?: string;
}) {
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const { toast } = useFeedback();

  const myUserId = (session?.user as { id?: string } | undefined)?.id;
  const guestAccessToken = forcedGuestAccessToken?.trim() || String(searchParams.get('guestAccessToken') ?? '').trim();
  const inviteToken = String(searchParams.get('inviteToken') ?? '').trim();
  const isGuestMode = guestAccessToken.length > 0;
  // The invite token goes back too: the bill's page copies the lasting /i/ link from it.
  const backHref = isGuestMode
    ? `/guest/access/${encodeURIComponent(guestAccessToken)}${inviteToken ? `?inviteToken=${encodeURIComponent(inviteToken)}` : ''}`
    : `/history?billId=${billId}`;

  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const [bill, setBill] = useState<PayBill>(NOTHING_LOADED);
  // This page's own slip closed the share.
  const [justPaid, setJustPaid] = useState(false);
  // The page has shown a part as paid, so what is paid in the end came in several transfers.
  const [paidInParts, setPaidInParts] = useState(false);

  const { title: billTitle, isDraft, owner, viewerName, notOnBill } = bill;
  const myShare = Number(bill.mine.amount) || 0;
  const paid = isParticipantPaid(bill.mine.paymentStatus);
  const money = shareMoney(bill.mine);
  // The slip was accepted, but the bill could not be read after it.
  const amountsUnread = paid && bill.mine.amount === undefined;

  const [tipText, setTipText] = useState('');
  // What to send now, with the tip; once paid, what was sent. A tip typed for a
  // transfer that this page did not see accepted is not part of that, and
  // "จ่ายแล้ว" is what was counted: a tip never is.
  const base = toSatang(paid ? money.paidAmount : money.due);
  const showsCounted = paid && (paidInParts || money.overpaid > 0);
  const tip = !paid || (justPaid && !showsCounted) ? toSatang(Number(tipText)) : 0;
  const total = fromSatang(addSatang(base, tip));

  const [qr, setQr] = useState<{ url: string; carries: string } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<SlipResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // The bill, from the guest link or from the signed-in session.
  const sessionName = session?.user?.name;
  const readBill = useCallback(async (): Promise<PayBill> => {
    if (isGuestMode) {
      const res = await fetch(`/api/guest/access/${encodeURIComponent(guestAccessToken)}/bill`, { cache: 'no-store' });
      const json = (await res.json()) as GuestAccessBill;
      if (!res.ok || !json.ok) throw new Error('load');
      return {
        title: json.bill.title ?? '',
        isDraft: json.bill.stage === 'draft',
        owner: typeof json.bill.createdBy === 'object' ? json.bill.createdBy : null,
        viewerName: json.guest.name ?? '',
        notOnBill: false,
        mine: json.guest,
        chargeLines: json.bill.chargeLines,
      };
    }

    const res = await fetch(`/api/bills/${billId}`, { cache: 'no-store' });
    const json = (await res.json()) as { bill?: BillDoc };
    if (!res.ok || !json.bill) throw new Error('load');
    const b = json.bill;
    const me = myUserId ? b.participants.find((p) => getUserId(p.userId) === myUserId) : undefined;
    return {
      title: b.title ?? '',
      isDraft: b.stage === 'draft',
      owner: typeof b.createdBy === 'object' ? b.createdBy : null,
      viewerName: me?.name ?? sessionName ?? '',
      notOnBill: !me,
      mine: me ?? {},
      chargeLines: b.chargeLines,
    };
  }, [billId, guestAccessToken, isGuestMode, myUserId, sessionName]);

  const showBill = useCallback((loaded: PayBill) => {
    setBill(loaded);
    if (shareMoney(loaded.mine).partlyPaid) setPaidInParts(true);
  }, []);

  useEffect(() => {
    let alive = true;
    readBill()
      .then((loaded) => {
        if (!alive) return;
        showBill(loaded);
        setLoadState('ready');
      })
      .catch(() => {
        if (alive) setLoadState('error');
      });
    return () => {
      alive = false;
    };
  }, [readBill, showBill, reloadKey]);

  // The PromptPay QR for the amount to send. It is shown only while it carries
  // the number and the amount on the page: drawing a new one takes a moment.
  const phone = digitsOnly(owner?.promptPayPhone);
  const qrShouldCarry = `${phone}:${total}`;
  const qrDataUrl = qr?.carries === qrShouldCarry ? qr.url : null;
  useEffect(() => {
    let alive = true;
    (async () => {
      setQrError(null);
      if (phone.length !== 10) {
        setQr(null);
        if (owner?.promptPayPhone) setQrError('เบอร์พร้อมเพย์ของเจ้าของบิลไม่ถูกต้อง โอนผ่านเลขบัญชีแทน');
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
  }, [owner?.promptPayPhone, phone, total, qrShouldCarry]);

  const step = payStep({ isGuest: isGuestMode, paid, isDraft, notOnBill, share: myShare });
  const canSubmit = useMemo(() => Boolean(file) && !checking && !paid && !isDraft, [file, checking, paid, isDraft]);

  async function saveQr() {
    if (!qrDataUrl) return;
    const fileName = `promptpay-${billTitle || billId}.png`.replace(/[\\/:*?"<>|\s]+/g, '-');
    const blob = await (await fetch(qrDataUrl)).blob();
    const qrFile = new File([blob], fileName, { type: 'image/png' });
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
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.ok(`คัดลอก${what}แล้ว`);
    } catch {
      toast.error(`คัดลอก${what}ไม่ได้ กรุณาจดเอง`);
    }
  }

  function clearFile() {
    setFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function submitSlip() {
    if (!file || !canSubmit) return;
    setChecking(true);
    setResult(null);
    try {
      const form = new FormData();
      form.append('file', await shrinkImage(file));
      form.append('autoPaid', 'true');
      if (isGuestMode) form.append('guestAccessToken', guestAccessToken);

      const res = await fetch(`/api/bills/${billId}/slip-check`, { method: 'POST', body: form });
      const json = (await res.json().catch(() => null)) as SlipResult | null;
      if (!json || typeof json !== 'object' || !('ok' in json)) {
        setResult({
          ok: false,
          message:
            res.status === 413
              ? 'รูปสลิปใหญ่เกินไป กรุณาใช้ภาพหน้าจอสลิปจากแอปธนาคาร'
              : 'ตรวจสลิปไม่สำเร็จ กรุณาลองอีกครั้ง',
        });
        return;
      }

      const nowPaid = json.ok && json.updatedParticipant.paymentStatus === 'paid';
      if (nowPaid || (!json.ok && refusalNeedsReload(res.status))) {
        // The share may have changed while the page was open. The answer appears
        // together with the bill as it is now, never beside an old amount.
        const fresh = await readBill().catch(() => null);
        const freshPaid = !!fresh && isParticipantPaid(fresh.mine.paymentStatus);
        if (fresh) showBill(fresh);
        else if (nowPaid) setBill((b) => ({ ...b, mine: { paymentStatus: 'paid' } }));
        else setLoadState('error');

        const closedByThisSlip = nowPaid && freshPaid;
        setJustPaid(closedByThisSlip);
        // Counted or paid: the slip is done with, and so is the tip, unless the page now shows it as sent.
        if (freshPaid || nowPaid || (!json.ok && json.counted)) {
          clearFile();
          if (!closedByThisSlip) setTipText('');
        }
      }
      setResult(json);
    } catch {
      setResult({ ok: false, message: 'เชื่อมต่อไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง' });
    } finally {
      setChecking(false);
    }
  }

  const guestLink =
    isGuestMode && typeof window !== 'undefined'
      ? inviteToken
        ? `${window.location.origin}/i/${encodeURIComponent(inviteToken)}`
        : `${window.location.origin}/guest/access/${encodeURIComponent(guestAccessToken)}/pay`
      : '';

  // Why a slip was refused, wherever the bill as it is now has taken the page.
  const refusal =
    result && !result.ok ? (
      // Not an error when the money was counted, or once the page shows the share as paid.
      <p className={`note ${paid || result.counted ? 'note-warn' : 'note-error'}`} role="alert">
        {result.message}
      </p>
    ) : null;

  if (loadState === 'loading') {
    return (
      <main className="mx-auto max-w-lg px-4 py-16 text-center">
        <Spinner label="กำลังโหลดบิล" />
      </main>
    );
  }

  if (loadState === 'error') {
    return (
      <main className="mx-auto max-w-lg space-y-3 px-4 py-10">
        {refusal}
        <div className="note note-error">
          <p className="font-semibold">เปิดบิลนี้ไม่ได้</p>
          <p className="mt-1">ลิงก์อาจหมดอายุ บิลอาจถูกลบ หรือคุณไม่ได้อยู่ในบิลนี้</p>
          <button
            type="button"
            className="btn btn-quiet btn-sm mt-3"
            onClick={() => {
              setResult(null);
              setLoadState('loading');
              setReloadKey((k) => k + 1);
            }}
          >
            ลองอีกครั้ง
          </button>
        </div>
      </main>
    );
  }

  const hasPromptPay = phone.length === 10;

  return (
    <main className="mx-auto max-w-5xl px-4 pt-6">
      {!isGuestMode ? (
        <Link href={backHref} className="touch-target text-sm font-semibold text-ink-soft underline underline-offset-4">
          กลับไปที่บิล
        </Link>
      ) : null}

      <div className="mt-3 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
        {/* What is owed, as the receipt it comes from. */}
        <Receipt>
          <div className="px-5 pb-3 pt-5">
            <p className="text-sm text-ink-soft">จ่ายให้ {owner?.name || 'เจ้าของบิล'}</p>
            <h1 className="text-xl font-bold text-ink break-words">{billTitle || 'บิล'}</h1>
            {viewerName ? <p className="text-sm text-ink-soft">ส่วนของ {viewerName}</p> : null}

            <div className="mt-4 space-y-2">
              {amountsUnread ? null : <Leader label="ยอดของคุณ" amount={myShare} />}
              <ShareBreakdown lines={bill.chargeLines} row={bill.mine} />
              {!paid && money.partlyPaid ? <Leader label="จ่ายแล้ว" amount={money.paidAmount} /> : null}
              {!paid && !isDraft && step !== 'nothingOwed' ? (
                <div className="leader">
                  <label htmlFor="tip" className="leader-label">
                    ทิปให้เจ้าของบิล
                  </label>
                  <span className="leader-dots" aria-hidden="true" />
                  <input
                    id="tip"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="0.00"
                    value={tipText}
                    onChange={(e) => setTipText(normalizeMoneyText(e.target.value))}
                    className="amount w-24 rounded-md border border-line px-2 py-1 text-right font-semibold focus:border-ink focus:outline-none"
                  />
                </div>
              ) : null}
            </div>

            {step !== 'nothingOwed' && !amountsUnread ? (
              <>
                <hr className="perforation my-3" />
                <div className="flex items-end justify-between gap-3">
                  <span className="font-semibold">{showsCounted ? 'จ่ายแล้ว' : 'ยอดโอน'}</span>
                  <span className="amount text-3xl font-bold text-ink">{formatAmount(total)}</span>
                </div>
              </>
            ) : null}
            <div className="mt-3 flex justify-end">
              {/* Issues #60, #72: "unpaid" shows only when something is owed, to a Guest and a User alike. */}
              <ShareStamp paid={paid} fresh={justPaid} amount={myShare} stage={isDraft ? 'draft' : 'active'} />
            </div>
          </div>
        </Receipt>

        <div className="space-y-5">
          {isDraft ? (
            <div className="note note-warn">
              <p className="font-semibold">ยังไม่ต้องโอน</p>
              <p className="mt-1">
                บิลนี้ยังเป็นฉบับร่าง เจ้าของบิลอาจยังแก้ยอดอยู่ รอให้เจ้าของบิลกดเปิดบิลก่อน แล้วกลับมาที่ลิงก์นี้อีกครั้ง
              </p>
            </div>
          ) : null}

          {notOnBill && !isGuestMode ? (
            <div className="note note-warn">คุณไม่ได้อยู่ในบิลนี้ จึงไม่มียอดที่ต้องจ่าย</div>
          ) : null}

          {step !== 'transfer' ? refusal : null}

          {step === 'paid' ? (
            <section className="panel p-5">
              <h2 className="text-lg font-bold text-ink">{justPaid ? 'จ่ายเรียบร้อย' : 'คุณจ่ายบิลนี้แล้ว'}</h2>
              <p className="mt-1 text-ink-soft">
                {justPaid
                  ? `ระบบตรวจสลิปผ่านแล้ว และแจ้ง ${owner?.name || 'เจ้าของบิล'} ให้แล้ว`
                  : 'ไม่ต้องทำอะไรเพิ่ม'}
              </p>
              {money.overpaid > 0 ? (
                <p className="mt-2 font-medium text-ink">จ่ายเกิน {formatAmount(money.overpaid)} บาท เจ้าของบิลจะคืนให้</p>
              ) : null}
              <Link href={backHref} className="btn btn-quiet mt-4">
                {isGuestMode ? 'กลับไปที่บิล' : 'ดูบิล'}
              </Link>
            </section>
          ) : step === 'nothingOwed' ? (
            <section className="panel p-5">
              <h2 className="text-lg font-bold text-ink">คุณไม่มียอดที่ต้องจ่าย</h2>
              <p className="mt-1 text-ink-soft">ส่วนของคุณในบิลนี้คือ 0.00 บาท ไม่ต้องโอนและไม่ต้องแนบสลิป</p>
              <Link href={backHref} className="btn btn-quiet mt-4">
                กลับไปที่บิล
              </Link>
            </section>
          ) : step === 'transfer' ? (
            <>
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
                        alt={`QR พร้อมเพย์ จ่าย ${formatAmount(total)} บาท ให้ ${owner?.name ?? 'เจ้าของบิล'}`}
                        className="mx-auto h-56 w-56 rounded-lg border border-line bg-white p-2"
                      />
                    ) : (
                      <div className="mx-auto h-56 w-56 rounded-lg border border-line bg-white" aria-hidden="true" />
                    )}
                    <div>
                      <p className="text-ink-soft">สแกนด้วยแอปธนาคาร ยอดเงินใส่ไว้ให้แล้ว</p>
                      <p className="mt-2 text-sm text-ink-soft">
                        พร้อมเพย์ <span className="amount font-semibold text-ink">{formatPhone(owner?.promptPayPhone ?? '')}</span>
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

                {owner?.bankAccountNumber ? (
                  <div className={hasPromptPay && qr ? 'mt-5 border-t border-line-soft pt-4' : 'mt-4'}>
                    <p className="text-sm text-ink-soft">{hasPromptPay ? 'หรือโอนเข้าบัญชี' : 'โอนเข้าบัญชี'}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">{owner.bank || 'ธนาคาร'}</p>
                        <p className="amount text-xl font-bold tracking-wide text-ink">{owner.bankAccountNumber}</p>
                        <p className="text-sm text-ink-soft">ชื่อบัญชี {owner.name}</p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-quiet btn-sm"
                        onClick={() => void copy(owner.bankAccountNumber ?? '', 'เลขบัญชี')}
                      >
                        <ClipboardDocumentIcon className="h-5 w-5" aria-hidden="true" />
                        คัดลอกเลขบัญชี
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>

              <section className="panel p-5" aria-labelledby="step-2">
                <StepTitle n={2}>
                  <span id="step-2">แนบสลิป</span>
                </StepTitle>
                <p className="mt-1 text-ink-soft">ระบบจะตรวจว่าโอนถึงบัญชีที่ถูกต้องและยอดครบ แล้วบันทึกว่าจ่ายแล้ว</p>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                  className="sr-only"
                  id="slip-file"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setResult(null);
                  }}
                />

                {previewUrl ? (
                  <div className="relative mt-4 overflow-hidden rounded-xl border border-line bg-table">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={previewUrl} alt="สลิปที่เลือก" className="mx-auto max-h-96 w-auto object-contain" />
                    <button
                      type="button"
                      onClick={() => {
                        clearFile();
                        setResult(null);
                      }}
                      disabled={checking}
                      className="absolute right-2 top-2 grid h-11 w-11 place-items-center rounded-full bg-ink/70 text-white"
                      aria-label="เอารูปสลิปออก"
                    >
                      <XMarkIcon className="h-6 w-6" aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <label
                    htmlFor="slip-file"
                    className="mt-4 flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-line bg-table/50 px-4 text-center text-ink-soft hover:border-ink-faint"
                  >
                    <CameraIcon className="h-8 w-8" aria-hidden="true" />
                    <span className="font-semibold text-ink">เลือกรูปสลิป</span>
                    <span className="text-sm">ภาพหน้าจอสลิปจากแอปธนาคาร หรือรูปถ่ายที่เห็น QR ชัด</span>
                  </label>
                )}

                <p className="hint mt-3">
                  สลิปจากกรุงเทพรอประมาณ 7 นาที และไทยพาณิชย์ประมาณ 2 นาทีหลังโอน ก่อนแนบ ระบบธนาคารจึงจะยืนยันได้
                </p>

                {refusal ? <div className="mt-3">{refusal}</div> : null}

                <button
                  type="button"
                  className="btn btn-primary btn-block mt-4"
                  disabled={!canSubmit}
                  onClick={() => void submitSlip()}
                >
                  {checking ? 'กำลังตรวจสลิป…' : 'ตรวจสลิปและยืนยันการจ่าย'}
                </button>
              </section>
            </>
          ) : null}

          {isGuestMode && guestLink ? (
            <section className="panel p-5">
              <h2 className="font-bold text-ink">เก็บลิงก์นี้ไว้</h2>
              <p className="mt-1 text-ink-soft">คุณไม่ได้สมัครสมาชิก ลิงก์นี้คือทางกลับมาดูหรือจ่ายบิลนี้</p>
              <button type="button" className="btn btn-quiet btn-sm mt-3" onClick={() => void copy(guestLink, 'ลิงก์')}>
                <ClipboardDocumentIcon className="h-5 w-5" aria-hidden="true" />
                คัดลอกลิงก์
              </button>
            </section>
          ) : null}
        </div>
      </div>
    </main>
  );
}
