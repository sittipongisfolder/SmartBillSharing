import type { ReactNode } from "react";
import { Wordmark } from "./AppShell";

// The frame of the pages a visitor sees before signing in. Beside the form sits
// what the app is for, shown rather than described: one bill of a meal, torn
// three ways, two of the shares already paid.

/** The headline and its line, on the dark ground of both widths. */
const HEADLINE = (
  <>
    กินด้วยกัน
    <br />
    จ่ายของใครของมัน
  </>
);
const ABOUT = 'ถ่ายรูปใบเสร็จ แบ่งยอดให้แต่ละคน ส่ง QR พร้อมเพย์ให้เพื่อน แล้วดูได้ทันทีว่าใครจ่ายแล้ว';

// One bill of 300, torn in three: a digit of the total on each piece, with one
// person's own share under it. The pieces start as one sheet and come apart once
// (.tear-* in app/globals.css).
const PIECES: Array<{ digit: string; name: string; paid: boolean; tear: string }> = [
  { digit: '3', name: 'มายด์', paid: true, tear: 'tear-left' },
  { digit: '0', name: 'ต้น', paid: true, tear: 'tear-middle' },
  { digit: '0', name: 'เบส', paid: false, tear: 'tear-right' },
];

/** The torn bill: a picture, whose lower end runs under the form's sheet or off the screen. */
function TornBill({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`grid select-none grid-cols-3 text-ink ${className}`}>
      {PIECES.map(({ digit, name, paid, tear }) => (
        <div key={name} className={`torn-piece bg-paper pb-14 pt-3 text-center max-lg:compact:pb-12 max-lg:compact:pt-2 lg:pb-28 lg:pt-6 ${tear}`}>
          <p className="font-display text-[4.5rem] font-bold leading-[0.95] tracking-tight max-lg:compact:text-[3.25rem] lg:text-[clamp(6rem,11vw,9.5rem)] lg:compact:text-[6rem]">{digit}</p>
          <p className="mx-4 mt-2 border-t-2 border-dashed border-line pt-2 text-sm leading-snug text-ink-soft max-lg:compact:mt-1 max-lg:compact:pt-1 lg:mx-7 lg:mt-4 lg:pt-4 lg:text-lg">{name}</p>
          <p className="amount text-lg font-bold leading-snug lg:text-2xl">100.00</p>
          <p className={`font-display text-sm font-bold leading-snug lg:text-lg ${paid ? 'text-paid' : 'text-owe'}`}>{paid ? 'จ่ายแล้ว' : 'ยังไม่จ่าย'}</p>
        </div>
      ))}
    </div>
  );
}

/**
 * The phone's top: the headline, and under it the torn bill, whose lower end is
 * tucked behind the sheet the form stands on. It is a picture: it covers no word.
 */
function PhoneIntro() {
  return (
    <div className="overflow-hidden bg-ink px-5 pt-3 text-white sm:px-10 lg:hidden">
      <div className="mx-auto max-w-sm">
        <div className="[&_a]:text-white">
          <Wordmark href="/" />
        </div>
        <p className="mt-3 compact:mt-2 font-display text-[2.25rem] compact:text-[1.875rem] font-bold leading-[1.15]">{HEADLINE}</p>
        <p className="mt-2 compact:mt-1 text-[0.9375rem] leading-relaxed compact:leading-snug text-white/85">{ABOUT}</p>
        <TornBill className="-mb-6 mt-6 compact:mt-3 short:hidden" />
      </div>
      <div className="short:h-6" />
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
    <div className={`grid min-h-dvh ${intro ? "max-lg:grid-rows-[auto_1fr]" : ""} lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]`}>
      {/* What the app does. On a phone it would push the form off screen: there PhoneIntro takes its place. */}
      <aside className="relative hidden overflow-hidden bg-ink px-12 py-10 text-white lg:flex lg:flex-col">
        <div className="[&_a]:text-white">
          <Wordmark href="/" />
        </div>
        <div className="my-auto pt-8">
          <p className="font-display text-[clamp(2.6rem,4.4vw,3.75rem)] font-bold leading-[1.15]">{HEADLINE}</p>
          <p className="mt-4 max-w-md text-lg text-white/85">{ABOUT}</p>
        </div>
        {/* It runs off the lower edge, as it does behind the form's sheet on a phone. */}
        <TornBill className="-mb-24 mt-10 max-w-3xl compact:mt-6 short:hidden" />
      </aside>

      {intro ? <PhoneIntro /> : null}

      <main className={`flex flex-col px-5 sm:px-10 lg:justify-center lg:py-10 ${intro ? 'torn-head relative bg-table pb-8 pt-9 max-lg:compact:pt-6 lg:bg-transparent lg:pt-10' : 'justify-center py-10'}`}>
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
