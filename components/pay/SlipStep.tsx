'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CameraIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { StepTitle } from '@/components/pay/StepTitle';

/** Step 2 of paying: the slip's picture and the button that has it checked. */
export function SlipStep({
  file,
  onFile,
  checking,
  canSubmit,
  refusal,
  onSubmit,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
  checking: boolean;
  canSubmit: boolean;
  refusal: ReactNode;
  onSubmit: () => void;
}) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      // The same picture can be chosen again.
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const url = URL.createObjectURL(file);
    // The browser's own blob: address, escaped so that no other text can stand in it.
    setPreviewUrl(encodeURI(url));
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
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
          onFile(e.target.files?.[0] ?? null);
        }}
      />

      {previewUrl ? (
        <div className="relative mt-4 overflow-hidden rounded-xl border border-line bg-table">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={previewUrl} alt="สลิปที่เลือก" className="mx-auto max-h-96 w-auto object-contain" />
          <button
            type="button"
            onClick={() => {
              onFile(null);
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
        onClick={onSubmit}
      >
        {checking ? 'กำลังตรวจสลิป…' : 'ตรวจสลิปและยืนยันการจ่าย'}
      </button>
    </section>
  );
}
