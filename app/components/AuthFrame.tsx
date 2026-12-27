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

/** The headline and its line, on the dark ground of both widths. */
const HEADLINE = (
  <>
    กินด้วยกัน
    <br />
    จ่ายของใครของมัน
  </>
);
const ABOUT = 'ถ่ายรูปใบเสร็จ แบ่งยอดให้แต่ละคน ส่ง QR พร้อมเพย์ให้เพื่อน แล้วดูได้ทันทีว่าใครจ่ายแล้ว';

// One bill of 300 torn in three: a digit of the total on each strip, with one
// person's own share under it. `edge` is the torn outline (app/globals.css).
const STRIPS: Array<{ digit: string; name: string; paid: boolean; shape: string }> = [
  { digit: '3', name: 'มายด์', paid: true, shape: 'h-44 rotate-[2.5deg]' },
  { digit: '0', name: 'ต้น', paid: true, shape: 'h-48 -rotate-1' },
  { digit: '0', name: 'เบส', paid: false, shape: 'h-[10.5rem] -rotate-[3.5deg]' },
];

/** The phone's top: the headline under the torn bill, which hangs in the free corner and covers no word. */
function PhoneIntro() {
  return (
    <div className="torn-foot relative overflow-hidden bg-ink px-5 pb-9 pt-3 text-white sm:px-10 lg:hidden">
      <div aria-hidden="true" className="pointer-events-none absolute -top-4 right-2 flex select-none gap-1.5 sm:right-10 short:hidden">
        {STRIPS.map(({ digit, name, paid, shape }) => (
          <div key={name} className={`torn-strip w-[4.25rem] origin-top bg-[#2c3c5f] pt-8 text-center text-[#dbe3f1] ${shape}`}>
            <p className="font-display text-[3.75rem] font-bold leading-none text-[#8c9dc0]">{digit}</p>
            <p className="mx-1.5 mt-2 border-t-2 border-dashed border-[#4a5c85] pt-1.5 text-sm leading-snug">{name}</p>
            <p className="amount text-base font-bold leading-snug text-white">100.00</p>
            <p className={`font-display text-xs font-bold ${paid ? 'text-[#7fd3b0]' : 'text-[#ff9f8f]'}`}>{paid ? 'จ่ายแล้ว' : 'ยังไม่จ่าย'}</p>
          </div>
        ))}
      </div>
      <div className="relative mx-auto max-w-sm">
        <div className="[&_a]:text-white">
          <Wordmark href="/" />
        </div>
        <p className="mt-[9.25rem] font-display text-[2rem] font-bold leading-tight short:mt-3">{HEADLINE}</p>
        <p className="mt-2 text-[0.9375rem] text-white/85">{ABOUT}</p>
      </div>
    </div>
  );
}

export default function AuthFrame({
  title,
  lead,
  children,
  footer,
  intro = false,
}: {
  title: string;
  lead?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** On a phone, show what the app is for above the form: the page a new person lands on. */
  intro?: boolean;
}) {
  return (
    <div className={`grid min-h-dvh ${intro ? "bg-paper max-lg:grid-rows-[auto_1fr] lg:bg-transparent" : ""} lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]`}>
      {/* What the app does. On a phone it would push the form off screen: there PhoneIntro takes its place. */}
      <aside className="relative hidden overflow-hidden bg-ink px-12 py-10 text-white lg:flex lg:flex-col">
        <div className="[&_a]:text-white">
          <Wordmark href="/" />
        </div>
        <div className="my-auto grid items-center gap-10 xl:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <p className="font-display text-[2.6rem] font-bold leading-[1.15]">
              {HEADLINE}
            </p>
            <p className="mt-4 max-w-sm text-lg text-white/75">{ABOUT}</p>
          </div>
          <SampleReceipt />
        </div>
      </aside>

      {intro ? <PhoneIntro /> : null}

      <main className={`flex flex-col px-5 sm:px-10 lg:justify-center lg:py-10 ${intro ? 'bg-paper pb-8 pt-5 lg:bg-transparent' : 'justify-center py-10'}`}>
        <div className="mx-auto w-full max-w-sm">
          {intro ? null : (
            <div className="lg:hidden">
              <Wordmark href="/" />
            </div>
          )}
          <h1 className={`text-[1.75rem] font-bold text-ink lg:mt-0 ${intro ? '' : 'mt-6'}`}>{title}</h1>
          {lead ? <p className="mt-1 text-ink-soft">{lead}</p> : null}
          <div className="mt-6">{children}</div>
          {footer ? <div className="mt-6 text-ink-soft">{footer}</div> : null}
        </div>
      </main>
    </div>
  );
}
