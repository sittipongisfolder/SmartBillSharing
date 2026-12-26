import Link from 'next/link';
import type { Metadata } from 'next';
import type { SplitType } from '@/lib/createBill';
import { SPLIT_TYPE_ORDER, splitTypeLabel } from '@/lib/labels';

export const metadata: Metadata = { title: 'สร้างบิล' };

// Each way of splitting is shown by a small drawing of what it does to the
// shares, so the choice is made by looking rather than by reading.

function EqualDrawing() {
  return (
    <svg viewBox="0 0 96 48" className="h-12 w-24" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <rect key={i} x={6 + i * 30} y={10} width={24} height={30} rx={3} fill="#16233b" opacity={0.85} />
      ))}
    </svg>
  );
}

function PercentDrawing() {
  const heights = [36, 22, 12];
  return (
    <svg viewBox="0 0 96 48" className="h-12 w-24" aria-hidden="true">
      {heights.map((h, i) => (
        <rect key={i} x={6 + i * 30} y={42 - h} width={24} height={h} rx={3} fill="#16233b" opacity={0.85} />
      ))}
    </svg>
  );
}

function ItemsDrawing() {
  return (
    <svg viewBox="0 0 96 48" className="h-12 w-24" aria-hidden="true">
      {[8, 22, 36].map((y, i) => (
        <g key={y}>
          <rect x={4} y={y - 4} width={34} height={8} rx={2} fill="#fb8c00" />
          <path
            d={`M40 ${y} C 56 ${y}, 56 ${[12, 36, 24][i]}, 70 ${[12, 36, 24][i]}`}
            stroke="#7b879c"
            strokeWidth={1.6}
            fill="none"
          />
        </g>
      ))}
      {[12, 24, 36].map((y) => (
        <circle key={y} cx={78} cy={y} r={6} fill="#16233b" opacity={0.85} />
      ))}
    </svg>
  );
}

const OPTIONS: Record<SplitType, { body: string; Drawing: () => React.JSX.Element }> = {
  equal: {
    body: 'ทุกคนจ่ายเท่ากัน เหมาะกับบุฟเฟต์ หมูกระทะ หรือค่าที่พัก',
    Drawing: EqualDrawing,
  },
  personal: {
    body: 'แต่ละคนจ่ายเฉพาะที่ตัวเองสั่ง จานที่กินด้วยกันหารกันเอง ค่าบริการและ VAT แบ่งตามสัดส่วน',
    Drawing: ItemsDrawing,
  },
  percentage: {
    body: 'กำหนดเป็นเปอร์เซ็นต์หรือจำนวนเงินของแต่ละคนเอง เช่น 50 / 30 / 20',
    Drawing: PercentDrawing,
  },
};

export default function OpenBillPage() {
  return (
    <main className="mx-auto max-w-3xl px-4 pt-6">
      <h1 className="text-2xl font-bold text-ink sm:text-[1.75rem]">สร้างบิล</h1>
      <p className="mt-1 text-ink-soft">เลือกวิธีหาร ทุกแบบถ่ายรูปใบเสร็จให้ระบบอ่านรายการได้</p>

      <ul className="mt-6 space-y-3">
        {SPLIT_TYPE_ORDER.map((type) => {
          const { body, Drawing } = OPTIONS[type];
          return (
            <li key={type}>
              <Link
                href={`/open-bill/new?type=${type}`}
                className="panel group flex items-center gap-4 p-4 transition-colors hover:border-ink-faint sm:gap-6 sm:p-5"
              >
                <span className="grid h-16 w-28 shrink-0 place-items-center rounded-lg bg-table">
                  <Drawing />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-display text-lg font-bold text-ink">{splitTypeLabel(type)}</span>
                  <span className="mt-0.5 block text-ink-soft">{body}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
