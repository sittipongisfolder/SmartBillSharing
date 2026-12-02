import type { ReactNode } from "react";
import { Leader, Receipt, ShareStamp } from "@/components/ui/Receipt";
import { Wordmark } from "./AppShell";

// The frame of the pages a visitor sees before signing in. Beside the form sits
// what the app is for, shown rather than described: one receipt from a meal,
// split three ways, two of them already paid.

const SAMPLE_ITEMS: Array<[string, number]> = [
  ["ส้มตำไทย", 60],
  ["ไก่ย่าง 1 ตัว", 180],
  ["ข้าวเหนียว 3", 30],
  ["น้ำเปล่า 2", 30],
];

const SAMPLE_PEOPLE: Array<[string, boolean]> = [
  ["มายด์", true],
  ["ต้น", true],
  ["เบส", false],
];

function SampleReceipt() {
  return (
    <Receipt className="w-full max-w-[19rem] rotate-[-2deg]">
      <div className="px-5 pb-3 pt-5 text-ink">
        <p className="font-display text-lg font-bold">ส้มตำเจ๊แดง</p>
        <p className="text-sm text-ink-soft">หารเท่ากัน 3 คน</p>

        <div className="mt-3 space-y-1 text-[0.9375rem]">
          {SAMPLE_ITEMS.map(([name, price]) => (
            <Leader key={name} label={name} amount={price} />
          ))}
        </div>

        <hr className="perforation my-3" />
        <Leader label="รวม" amount={300} strong />

        <ul className="mt-3 space-y-2">
          {SAMPLE_PEOPLE.map(([name, paid]) => (
            <li key={name} className="flex items-center justify-between gap-3">
              <span>
                {name} <span className="amount text-ink-soft">100.00</span>
              </span>
              <ShareStamp paid={paid} />
            </li>
          ))}
        </ul>
      </div>
    </Receipt>
  );
}

export default function AuthFrame({
  title,
  lead,
  children,
  footer,
}: {
  title: string;
  lead?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
      {/* What the app does. On a phone it would push the form off screen, so it waits for a wide one. */}
      <aside className="relative hidden overflow-hidden bg-ink px-12 py-10 text-white lg:flex lg:flex-col">
        <div className="[&_a]:text-white">
          <Wordmark href="/" />
        </div>
        <div className="my-auto grid items-center gap-10 xl:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <p className="font-display text-[2.6rem] font-bold leading-[1.15]">
              กินด้วยกัน
              <br />
              จ่ายของใครของมัน
            </p>
            <p className="mt-4 max-w-sm text-lg text-white/75">
              ถ่ายรูปใบเสร็จ แบ่งยอดให้แต่ละคน ส่ง QR พร้อมเพย์ให้เพื่อน แล้วดูได้ทันทีว่าใครจ่ายแล้ว
            </p>
          </div>
          <SampleReceipt />
        </div>
      </aside>

      <main className="flex flex-col justify-center px-5 py-10 sm:px-10">
        <div className="mx-auto w-full max-w-sm">
          <div className="lg:hidden">
            <Wordmark href="/" />
          </div>
          <h1 className="mt-6 text-[1.75rem] font-bold text-ink lg:mt-0">{title}</h1>
          {lead ? <p className="mt-1 text-ink-soft">{lead}</p> : null}
          <div className="mt-6">{children}</div>
          {footer ? <div className="mt-6 text-ink-soft">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}
