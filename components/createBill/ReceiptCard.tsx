"use client";
/* eslint-disable @next/next/no-img-element */

// Section 1's card: the receipt in its four states (empty, reading, failed,
// done). The reason of a failed read stays here until the person acts.
import { useRef, type ReactNode } from "react";
import { CameraIcon, CheckIcon } from "@heroicons/react/24/outline";
import type { DoneCard, PickMode, ReceiptCard as Card } from "@/lib/createBill/receiptStep";

function Thumb({ url, small }: { url: string; small?: boolean }) {
  const size = small ? "h-[4.75rem] w-14" : "h-24 w-[4.5rem]";
  if (url) return <img src={url} alt="" className={`${size} shrink-0 rounded-[10px] border border-line bg-white object-cover`} />;
  return (
    <div className={`${size} flex shrink-0 flex-col gap-1.5 rounded-[10px] border border-line bg-gradient-to-b from-white to-table p-2`} aria-hidden="true">
      <i className="block h-1 rounded bg-line" />
      <i className="block h-1 w-1/2 rounded bg-line-soft" />
      <i className="block h-1 rounded bg-line" />
      <i className="block h-1 w-1/2 rounded bg-line-soft" />
    </div>
  );
}

/** What is true of the earlier photo while a newer one's failure shows. */
const HELD_TEXT: Record<DoneCard["photo"], string> = {
  saved: "บิลนี้ยังเก็บรูปเดิมนี้ไว้",
  saving: "กำลังเก็บรูปเดิมนี้ไว้กับบิล",
  failed: "ยังเก็บรูปเดิมนี้ไว้กับบิลไม่ได้",
};

export function ReceiptCard({
  card,
  held,
  photoUrl,
  onChoose,
  onManual,
  onView,
  openPicker,
}: {
  card: Card;
  /** The last photo that was used, shown under a newer photo's failure. */
  held: DoneCard | null;
  photoUrl: string;
  onChoose: (file: File, mode: PickMode) => void;
  onManual: () => void;
  onView: () => void;
  /** Lets the page open the photo picker (the review's "ลองถ่ายใหม่"). */
  openPicker?: { current: ((mode: PickMode) => void) | null };
}) {
  const scanInput = useRef<HTMLInputElement>(null);
  const keepInput = useRef<HTMLInputElement>(null);
  const open = (mode: PickMode) => (mode === "scan" ? scanInput : keepInput).current?.click();
  if (openPicker) openPicker.current = open;

  const picked = (mode: PickMode) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Cleared so the same photo can be chosen again after a failure.
    e.target.value = "";
    if (file) onChoose(file, mode);
  };

  let body: ReactNode;
  if (card.phase === "empty") {
    body = (
      <div className="rounded-[14px] border-2 border-dashed border-line bg-paper px-4 py-5 text-center">
        <div className="mx-auto grid h-11 w-11 place-items-center rounded-full bg-table text-ink">
          <CameraIcon className="h-6 w-6" aria-hidden="true" />
        </div>
        <p className="mt-2 font-display text-base font-bold">ถ่ายรูปหรือเลือกรูปใบเสร็จ</p>
        <p className="mx-auto mt-1 max-w-xs text-sm text-ink-soft">ระบบจะอ่านรายการและยอดรวมให้ ตรวจแก้ได้ก่อนบันทึก</p>
        <button type="button" className="btn btn-primary btn-block mt-3" onClick={() => open("scan")}>
          สแกนใบเสร็จ
        </button>
        <button type="button" className="btn btn-quiet btn-block mt-2" onClick={() => open("keep")}>
          เก็บรูปไว้เฉย ๆ (ไม่อ่านรายการ)
        </button>
        <button type="button" className="touch-target mt-1 min-h-11 px-3 text-sm font-semibold text-ink-soft underline" onClick={onManual}>
          ไม่มีใบเสร็จ กรอกเอง
        </button>
      </div>
    );
  } else if (card.phase === "reading" || card.phase === "review") {
    const reading = card.phase === "reading";
    const keep = reading && card.mode === "keep";
    body = (
      <div className="rounded-[14px] border-2 border-dashed border-line bg-paper p-4" aria-busy={reading} role="status">
        <div className="flex items-center gap-3">
          <Thumb url={photoUrl} />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 font-display text-base font-bold">
              {reading ? <span className="h-[1.125rem] w-[1.125rem] shrink-0 animate-spin rounded-full border-[2.5px] border-line border-t-ink" aria-hidden="true" /> : null}
              {keep ? "กำลังเก็บรูป" : reading ? "กำลังอ่านใบเสร็จ" : "รออยู่ที่ตรวจรายการ"}
            </p>
            <p className="mt-0.5 truncate text-sm text-ink-soft">
              {card.fileName}
              {reading && !keep ? " · ใช้เวลาไม่เกิน 90 วินาที" : ""}
            </p>
          </div>
        </div>
        {reading ? (
          <>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-line-soft" aria-hidden="true">
              <div className="h-full w-3/5 animate-pulse rounded-full bg-saffron" />
            </div>
            <p className="mt-1.5 text-sm text-ink-soft">
              {keep ? "ย่อรูปแล้วเก็บไว้กับบิลนี้" : "ย่อรูป แล้วส่งให้ระบบอ่าน รายการจะขึ้นให้ตรวจก่อนใช้"}
            </p>
          </>
        ) : null}
      </div>
    );
  } else if (card.phase === "failed") {
    body = (
      <div className="rounded-[14px] border-[1.5px] border-[#eab9b4] bg-owe-wash p-4" role="alert">
        <p className="font-display text-base font-bold text-[#8c241d]">{card.mode === "keep" ? "เก็บรูปไม่สำเร็จ" : "อ่านใบเสร็จไม่สำเร็จ"}</p>
        <p className="mb-3 mt-0.5 text-sm text-[#8c241d]">{card.reason}</p>
        {held ? (
          <div className="mb-3 flex items-center gap-3 rounded-[10px] bg-paper p-2">
            <Thumb url={photoUrl} small />
            <div className="min-w-0 flex-1">
              <p className="truncate font-bold">{held.fileName}</p>
              <p className={`text-sm ${held.photo === "failed" ? "text-saffron-deep" : "text-ink-soft"}`}>{HELD_TEXT[held.photo]}</p>
            </div>
          </div>
        ) : null}
        <div className="flex gap-2">
          <button type="button" className="btn btn-primary flex-1" onClick={() => open(card.mode)}>
            ลองถ่ายใหม่
          </button>
          <button type="button" className="btn btn-quiet flex-1" onClick={onManual}>
            กรอกเอง
          </button>
        </div>
      </div>
    );
  } else {
    const kept = card.outcome.kind === "kept";
    body = (
      <div className="panel flex items-center gap-3 p-3">
        <Thumb url={photoUrl} small />
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{card.fileName}</p>
          <p className="flex items-center gap-1 text-sm font-semibold text-paid">
            <CheckIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            {kept ? "เก็บรูปไว้กับบิลแล้ว" : `อ่านแล้ว ${card.outcome.kind === "read" ? card.outcome.count : 0} รายการ · ตรวจแล้ว`}
          </p>
          {card.photo === "failed" ? (
            <p className="text-sm text-saffron-deep">ยังเก็บรูปไว้กับบิลไม่ได้ บันทึกบิลได้ตามปกติ หรือกด “เปลี่ยนรูป” เพื่อลองใหม่</p>
          ) : null}
          <div className="-ml-2 flex gap-1">
            <button type="button" className="touch-target min-h-11 min-w-11 justify-center px-2 text-sm font-semibold underline" onClick={onView} disabled={!photoUrl}>
              ดูรูป
            </button>
            <button type="button" className="touch-target min-h-11 min-w-11 justify-center px-2 text-sm font-semibold underline" onClick={() => open(kept ? "keep" : "scan")}>
              เปลี่ยนรูป
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {body}
      <input ref={scanInput} type="file" accept="image/*" className="hidden" onChange={picked("scan")} aria-label="เลือกรูปใบเสร็จเพื่อสแกน" tabIndex={-1} />
      <input ref={keepInput} type="file" accept="image/*" className="hidden" onChange={picked("keep")} aria-label="เลือกรูปใบเสร็จเพื่อเก็บไว้" tabIndex={-1} />
    </div>
  );
}
