import type { ReactNode } from 'react';

/** "เบส → มายด์": who sends to whom. */
export default function TransferLine({ from, to, children }: { from: string; to: string; children?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="flex min-w-0 flex-wrap items-center gap-x-3 font-semibold text-ink">
        <span className="wrap-anywhere">{from}</span>
        <svg width="36" height="12" viewBox="0 0 44 12" role="img" aria-label="โอนให้" className="shrink-0">
          <path d="M0 6h40M34 1l6 5-6 5" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
        <span className="wrap-anywhere">{to}</span>
      </p>
      {children}
    </div>
  );
}
