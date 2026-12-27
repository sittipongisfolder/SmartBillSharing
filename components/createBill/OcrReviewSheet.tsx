"use client";
/* eslint-disable @next/next/no-img-element */

// "ตรวจรายการที่อ่านได้": what the receipt reader found, as a bottom sheet with
// rows of 44 px or more. The person ticks, edits quantity and price, then uses
// the read or drops it; the rules (what is ticked, the three totals, what the
// form gets) are in lib/createBill/ocrReview.ts.
import { useMemo, useRef, useState } from "react";
import { Portal } from "@headlessui/react";
import { MagnifyingGlassPlusIcon } from "@heroicons/react/24/outline";
import { ImageZoomModal } from "@/components/ImageZoomModal";
import { Sheet } from "@/components/ui/Sheet";
import { formatAmount, parseMoney } from "@/lib/money";
import { lineTotal, quantity } from "@/lib/createBill";
import type { AcceptedRead } from "@/lib/createBill/ocrAccept";
import { chargeLabel, reviewBill, reviewRows, tickedRows, tookDishOff, totalSource, withCharges, withUnreadDish, type OcrRead, type ReviewRow, type TotalSource } from "@/lib/createBill/ocrReview";
import type { ChargeRow } from "@/lib/createBill/types";
import { MoneyField, QtyStepper, Segmented } from "./kit";

const SOURCES: ReadonlyArray<{ value: TotalSource; label: string }> = [
  { value: "receipt", label: "ตามใบเสร็จ" },
  { value: "items", label: "ตามรายการที่เลือก" },
];

export function OcrReviewSheet({
  read: whole,
  formLines,
  fileName,
  imageUrl,
  newId,
  onAccept,
  onReject,
  onRetry,
}: {
  read: OcrRead;
  /** The Charge lines the form has now: they stay when the receipt gives none. */
  formLines: ChargeRow[];
  fileName: string;
  imageUrl: string;
  newId: () => string;
  onAccept: (accepted: AcceptedRead) => void;
  /** "ไม่ใช้ข้อมูลนี้", the close button and Escape: the read is dropped. */
  onReject: () => void;
  /** "ลองถ่ายใหม่" on an empty read: drop it and choose another photo. */
  onRetry: () => void;
}) {
  const [rows, setRows] = useState<ReviewRow[]>(() => reviewRows(whole.items, newId));
  const [charged, setCharged] = useState<boolean[]>(() => whole.charges.map(() => true));
  const read = useMemo(() => withCharges(whole, charged), [whole, charged]);
  const billRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(false);
  // The zoom sits inside the sheet's dialog: the Escape or the tap that closes the zoom reaches
  // the dialog too, and would drop the read with it. A ref (not the state) because the state is
  // already false when the dialog's own listener runs.
  const zoomOpenRef = useRef(false);
  const openZoom = () => {
    zoomOpenRef.current = true;
    setZoom(true);
  };
  const closeZoom = () => {
    setZoom(false);
    window.setTimeout(() => {
      zoomOpenRef.current = false;
    }, 0);
  };
  const closeSheet = () => {
    if (!zoomOpenRef.current) onReject();
  };
  const [picked, setPicked] = useState<TotalSource | null>(null);
  const source = picked ?? totalSource(rows, read, charged.includes(false));
  const bill = useMemo(() => reviewBill(rows, read, source, charged.length > 0 ? [] : formLines), [rows, read, source, charged, formLines]);

  const patch = (index: number, next: Partial<ReviewRow["row"]>) =>
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, row: { ...r.row, ...next } } : r)));
  const tickAll = (checked: boolean) => setRows((prev) => prev.map((r) => ({ ...r, checked })));

  const footer = (
    <div className="flex flex-col-reverse gap-2 sm:flex-row">
      <button type="button" className="btn btn-quiet min-h-12 flex-1" onClick={onReject}>
        ไม่ใช้ข้อมูลนี้
      </button>
      <button
        type="button"
        className="btn btn-primary min-h-12 flex-1"
        disabled={bill.count === 0}
        onClick={() => 
          onAccept({
            title: read.title,
            rawText: read.rawText,
            rows: tickedRows(rows),
            charges: read.charges,
            hadCharges: whole.charges.length > 0,
            total: source === "receipt" ? read.printedTotal : null,
          })
        }
      >
        ใช้ข้อมูลนี้
      </button>
    </div>
  );

  return (
    <Sheet open onClose={closeSheet} title="ตรวจรายการที่อ่านได้" footer={rows.length === 0 ? undefined : footer}>
      <div className="flex items-center gap-3">
        {imageUrl ? <img src={imageUrl} alt="รูปใบเสร็จ" className="h-[4.75rem] w-14 shrink-0 rounded-[10px] border border-line bg-white object-cover" /> : null}
        <p className="min-w-0 flex-1 truncate text-sm text-ink-soft">ไฟล์: {fileName}</p>
        {imageUrl ? (
          <button
            type="button"
            className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-line text-ink hover:bg-table"
            aria-label="ซูมดูรูป"
            onClick={openZoom}
          >
            <MagnifyingGlassPlusIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {read.title ? (
        <div className="panel mt-3 px-3 py-2">
          <p className="text-sm text-ink-soft">ชื่อบิล</p>
          <p className="font-bold">{read.title}</p>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-line px-4 py-6 text-center">
          <p className="font-display text-base font-bold">ไม่พบรายการสินค้า</p>
          <p className="mt-1 text-sm text-ink-soft">ลองถ่ายรูปใหม่ให้เห็นตัวหนังสือชัดขึ้น หรือกรอกรายการเอง</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className="btn btn-primary min-h-12 flex-1" onClick={onRetry}>
              ลองถ่ายใหม่
            </button>
            <button type="button" className="btn btn-quiet min-h-12 flex-1" onClick={onReject}>
              กรอกเอง
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="font-bold">เลือกรายการที่จะใช้</p>
              <p className="text-sm text-ink-soft">เลือกแล้ว {bill.count} รายการ</p>
            </div>
            <div className="flex gap-2">
              <button type="button" className="btn btn-quiet btn-sm" disabled={rows.every((r) => r.checked)} onClick={() => tickAll(true)}>
                เลือกทั้งหมด
              </button>
              <button type="button" className="btn btn-quiet btn-sm" disabled={!rows.some((r) => r.checked)} onClick={() => tickAll(false)}>
                ล้างทั้งหมด
              </button>
            </div>
          </div>

          <ul className="mt-3 space-y-2">
            {rows.map((r, index) => (
              <li key={r.row.id} className={`rounded-xl border border-line p-3 ${r.checked ? "bg-paper" : "bg-table"}`}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="h-6 w-6 shrink-0 accent-[var(--color-ink)]"
                    checked={r.checked}
                    onChange={() => setRows((prev) => prev.map((x, i) => (i === index ? { ...x, checked: !x.checked } : x)))}
                    aria-label={`เลือก ${r.row.name}`}
                  />
                  <span className="min-w-0 flex-1 break-words font-medium">{r.row.name || "(ไม่มีชื่อ)"}</span>
                </label>
                <div className="mt-2 grid grid-cols-[auto_1fr] items-center gap-3">
                  <QtyStepper label={`จำนวน ${r.row.name}`} value={quantity(r.row.qty)} onChange={(n) => patch(index, { qty: String(n) })} />
                  <MoneyField
                    id={`ocr-price-${index}`}
                    label={`ราคาต่อหน่วย ${r.row.name}`}
                    value={r.row.price === "" ? "" : parseMoney(r.row.price) || 0}
                    onText={(text) => patch(index, { price: text })}
                  />
                </div>
                <p className="mt-2 flex justify-between text-sm text-ink-soft">
                  รวม
                  <span className="amount font-semibold text-ink">{formatAmount(lineTotal(r.row))} ฿</span>
                </p>
              </li>
            ))}
          </ul>

          {whole.charges.length > 0 ? (
            <section className="mt-4" aria-labelledby="ocr-charges">
              <h3 id="ocr-charges" className="font-bold">
                ค่าใช้จ่ายและส่วนลดบนใบเสร็จ
              </h3>
              <p className="text-sm text-ink-soft">เติมลงบิลให้เอง แก้ได้ในหน้าถัดไป</p>
              <ul className="mt-2 divide-y divide-line-soft rounded-xl border border-line px-3">
                {whole.charges.map((charge, i) => (
                  <li key={charge.name}>
                    <label className="flex min-h-12 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        className="h-6 w-6 shrink-0 accent-[var(--color-ink)]"
                        checked={charged[i]}
                        onChange={() => setCharged((prev) => prev.map((on, j) => (j === i ? !on : on)))}
                      />
                      <span className="min-w-0 flex-1 break-words font-medium">{chargeLabel(charge)}</span>
                      <span className="amount shrink-0 font-semibold">{charged[i] ? `${formatAmount(bill.lines.find((line) => line.name === charge.name)?.amount ?? 0)} ฿` : "ไม่ใช้"}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="panel mt-3 space-y-1.5 bg-table p-3 text-sm" data-testid="ocr-bill" ref={billRef} tabIndex={-1} role="group" aria-label="ยอดรวมบิลจากใบเสร็จ">
            <p className="flex justify-between text-ink-soft">
              รวมรายการที่เลือก <span className="amount font-semibold text-ink">{formatAmount(bill.itemsTotal)}</span>
            </p>
            {bill.lines.map((line, i) => (
              <p key={i} className="flex justify-between gap-3 text-ink-soft">
                <span className="min-w-0 break-words">{line.name}</span>
                <span className="amount font-semibold text-ink">{formatAmount(line.amount)}</span>
              </p>
            ))}
            <p className="flex justify-between border-t border-line pt-1.5 text-base font-bold">
              ยอดรวมบิล <span className="amount">{formatAmount(bill.total)}</span>
            </p>
            {read.printedTotal === null ? (
              <p className="text-ink-soft">อ่านยอดรวมบนใบเสร็จไม่ได้ กรุณาเทียบกับใบเสร็จก่อนใช้</p>
            ) : bill.missing === 0 && bill.total === read.printedTotal ? (
              <p className="font-medium text-paid">✓ ตรงกับยอดบนใบเสร็จ</p>
            ) : null}
          </div>
          {read.printedTotal !== null && bill.missing !== 0 ? (
            <div className="mt-3" role="group" aria-label="ยอดไม่ตรงกับใบเสร็จ">
              <p role="status" className="text-sm font-medium text-saffron-deep">
                {bill.missingFood
                  ? `อาหาร${bill.missingFood > 0 ? "ขาดไป" : "เกินมา"} ${formatAmount(bill.missingFood > 0 ? bill.missingFood : -bill.missingFood)} ฿ จากที่พิมพ์บนใบเสร็จ`
                  : `ใบเสร็จ ${formatAmount(read.printedTotal)} ฿ ${bill.missing > 0 ? "มากกว่า" : "น้อยกว่า"}ยอดที่คิดจากรายการ ${formatAmount(bill.missing > 0 ? bill.missing : -bill.missing)} ฿`}{" "}
                กรุณาตรวจว่ามีรายการขาดหรืออ่านผิดไหม
              </p>
              {bill.missingFood !== null && bill.missingFood > 0 && !tookDishOff(rows) ? (
                <button type="button" className="btn btn-quiet mt-2 min-h-11 w-full" onClick={() => {
                    setRows((prev) => withUnreadDish(prev, bill.missingFood ?? 0, newId));
                    // This button goes away: the sums it changed are read out next.
                    billRef.current?.focus();
                  }}>
                  เพิ่มรายการที่ขาด {formatAmount(bill.missingFood)} ฿
                </button>
              ) : null}
              <div className="mt-2">
                <Segmented label="ใช้ยอดรวม" options={SOURCES} value={source} onChange={setPicked} />
              </div>
              {source === "receipt" ? <p className="mt-1 text-sm text-ink-soft">ส่วนต่างจะเป็นบรรทัด “ปรับยอด” ในบิล</p> : null}
            </div>
          ) : null}
        </>
      )}

      <Portal>
        <ImageZoomModal isOpen={zoom} imageUrl={imageUrl || null} title={fileName || "รูปใบเสร็จ"} onClose={closeZoom} />
      </Portal>
    </Sheet>
  );
}
