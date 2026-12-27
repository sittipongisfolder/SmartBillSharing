'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Sheet } from '@/components/ui/Sheet';
import { useFeedback } from '@/components/ui/Feedback';
import { api } from '@/lib/client/api';
import { deleteView, mustBeDone, refusalLine, refusalOf, type DeleteRefusal } from '@/lib/client/deleteAccount';

type Account = { id: string; name: string; email: string; deletedAt: string | null };

/**
 * Deletes an account for good, after the Admin has typed its email. The rules
 * are in lib/client/deleteAccount.ts. It stays mounted while closed: a request
 * goes on when the dialog is closed, and a refusal opens it again.
 */
export default function DeleteAccountDialog({
  account,
  open,
  onOpenChange,
  running,
  onRunningChange,
  refresh,
  onDeleted,
  onDismiss,
}: {
  account: Account;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  running: boolean;
  onRunningChange: (running: boolean) => void;
  /** Reads the account again; the page and this dialog stay as they are when that fails. */
  refresh: () => Promise<unknown>;
  /** Shows the page of the deleted account. */
  onDeleted: () => Promise<void>;
  /** The Admin closed the dialog, and nothing runs. `unsure`: how the last request ended is not known. */
  onDismiss: (unsure: boolean) => void;
}) {
  const { toast } = useFeedback();
  const [typed, setTyped] = useState('');
  const [refusal, setRefusal] = useState<DeleteRefusal | null>(null);
  // A deletion replaces the name and the address on the account. The dialog
  // keeps the real ones, so that the last step can still be sent again.
  const [person, setPerson] = useState({ name: account.name, email: account.email });
  if (!account.deletedAt && (account.name !== person.name || account.email !== person.email)) {
    setPerson({ name: account.name, email: account.email });
  }

  // The server said so, and the page may not have been read again since.
  const [knownGone, setKnownGone] = useState(false);
  const view = deleteView({ typed, email: person.email, running, deleted: knownGone || !!account.deletedAt, refusal });

  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A new refusal is read first, also when it opened the dialog again. After
  // the dialog's own first focus, which goes to the button that deletes nothing.
  const refusalRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || !refusal) return;
    const timer = setTimeout(() => refusalRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [open, refusal]);

  const close = () => {
    onOpenChange(false);
    setTyped('');
    setRefusal(null);
  };

  const dismiss = () => {
    // The request goes on, and a refusal needs what was typed.
    if (inFlight.current) return onOpenChange(false);
    close();
    onDismiss(refusal?.unknown === true);
  };

  const send = async () => {
    if (!view.canSend || inFlight.current) return;
    inFlight.current = true;
    onRunningChange(true);
    setRefusal(null);
    try {
      mustBeDone(await api(`/api/admin/users/${account.id}`, { method: 'DELETE', json: { confirmEmail: typed } }));
      toast.ok(`ลบบัญชี ${person.name} แล้ว`);
      if (mounted.current) await onDeleted();
      close();
    } catch (e) {
      const why = refusalOf(e);
      // The account may be suspended now, or gone: the page shows it.
      if (mounted.current) await refresh();
      // The Admin has left the page: the message goes with them.
      if (!mounted.current) return toast.error(refusalLine(why, person.name));
      if (why.deleted) setKnownGone(true);
      setRefusal(why);
      onOpenChange(true);
    } finally {
      inFlight.current = false;
      onRunningChange(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={dismiss}
      title={view.gone ? 'บัญชีนี้ถูกลบแล้ว' : 'ลบบัญชีนี้ถาวร?'}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {/* The safest control has the focus first. */}
          <button type="button" className="btn btn-quiet" onClick={dismiss} data-autofocus>
            {view.closeText}
          </button>
          {/* While it runs the button keeps the keyboard's focus, so it is not `disabled` then. */}
          <button
            type="button"
            className="btn btn-danger"
            disabled={!view.canSend && !running}
            aria-disabled={running || undefined}
            onClick={() => void send()}
          >
            {running ? 'กำลังลบ…' : refusal ? 'สั่งลบอีกครั้ง' : 'ลบบัญชีถาวร'}
          </button>
        </div>
      }
    >
      {refusal ? (
        <div ref={refusalRef} tabIndex={-1} role="alert" className="note note-error mb-4 wrap-anywhere">
          <p>{view.text}</p>
          {view.warning ? <p className="mt-1 font-semibold">{view.warning}</p> : null}
          {refusal.bills.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {refusal.bills.map((bill) => (
                <li key={bill.id}>
                  {/* In a new tab: the dialog and the typed email stay. */}
                  <Link
                    href={`/admin/bills/${bill.id}`}
                    target="_blank"
                    className="touch-target font-semibold underline underline-offset-4"
                  >
                    {bill.title}
                    <span className="sr-only"> (เปิดในแท็บใหม่)</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {running ? (
        <p role="status" className="note note-warn mb-4">
          กำลังลบ อาจใช้เวลาสักครู่ ปิดกล่องนี้ได้ แล้วจะแจ้งผลเมื่อเสร็จ แต่อย่าปิดหรือโหลดหน้าเว็บนี้ใหม่
        </p>
      ) : null}

      {view.gone ? null : (
        <>
          <p className="font-semibold text-ink wrap-anywhere">{person.name}</p>
          <p className="text-ink wrap-anywhere">{person.email}</p>
          <p className="mt-1 font-semibold text-owe">ลบแล้วกู้คืนไม่ได้</p>

          <h3 className="mt-3 font-bold text-ink">สิ่งที่จะถูกลบ</h3>
          <ul className="list-disc pl-5 text-ink-soft">
            <li>ชื่อ อีเมล รหัสผ่าน บัญชีธนาคาร พร้อมเพย์ และการเชื่อม LINE โดยจะออกจากระบบทุกที่ทันที</li>
            <li>รูปสลิปของบัญชีนี้ รวมทั้งรูปใบเสร็จและสลิปทุกใบในบิลที่บัญชีนี้สร้าง</li>
            <li>บิลร่าง รายชื่อเพื่อน การแจ้งเตือนและการตั้งค่า ส่วนลิงก์เชิญที่สร้างไว้จะใช้ไม่ได้</li>
            <li>ชื่อ อีเมล และ IP ของคนนี้ในบันทึกการใช้งาน ยกเว้นที่บอกไว้ด้านล่าง</li>
          </ul>

          <h3 className="mt-3 font-bold text-ink">สิ่งที่ยังอยู่</h3>
          <ul className="list-disc pl-5 text-ink-soft">
            <li>บิลที่เปิดแล้ว พร้อมยอด สถานะการจ่าย และเลขอ้างอิงสลิป โดยแสดงชื่อเป็น “ผู้ใช้ที่ถูกลบ”</li>
            <li>ข้อความที่พิมพ์ไว้ในบิลและในการแจ้งเตือนของคนอื่น ซึ่งอาจมีชื่อของคนนี้</li>
            <li>
              รายการในบันทึกการใช้งาน ซึ่งอาจยังมีชื่อของคนนี้ในชื่อบิล หรือในรายการจ่ายเงินของบิลที่ลบไปแล้ว ที่มีคนชื่อซ้ำกัน หรือที่เคยเปลี่ยนชื่อคนนี้
            </li>
          </ul>

          <label className="label mt-4" htmlFor="delete-email">
            พิมพ์อีเมลของบัญชีนี้เพื่อยืนยัน
          </label>
          {/* type="text": an email field drops the spaces around what was typed. */}
          <input
            id="delete-email"
            type="text"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="field"
            value={typed}
            readOnly={running}
            onChange={(e) => setTyped(e.target.value)}
            aria-invalid={view.mismatch}
            aria-describedby="delete-email-hint"
          />
          <p id="delete-email-hint" className={`mt-1 text-sm ${view.mismatch ? 'text-owe' : 'text-ink-soft'}`}>
            {view.mismatch ? 'ยังไม่ตรงกับอีเมลของบัญชีนี้' : 'ต้องตรงทุกตัว รวมตัวพิมพ์ใหญ่เล็กและช่องว่าง'}
          </p>
        </>
      )}
    </Sheet>
  );
}
