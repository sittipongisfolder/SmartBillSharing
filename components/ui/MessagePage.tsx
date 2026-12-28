import type { ReactNode } from 'react';
import { Receipt } from '@/components/ui/Receipt';

/** A page that has only something to say: what happened, and the way on. */
export default function MessagePage({ title, children, action, code }: { title: string; children: ReactNode; action: ReactNode; code?: string }) {
  return (
    <main className="mx-auto max-w-md px-4 pb-10 pt-12 sm:pt-20">
      <Receipt>
        <div className="px-6 pb-8 pt-8">
          <h1 className="font-display text-2xl font-bold text-ink">{title}</h1>
          <p className="mt-2 text-ink-soft">{children}</p>
          <hr className="perforation my-5" />
          <div className="flex flex-wrap gap-2">{action}</div>
          {code ? <p className="mt-4 text-sm text-ink-soft">รหัสสำหรับแจ้งผู้ดูแล: {code}</p> : null}
        </div>
      </Receipt>
    </main>
  );
}
