import type { ReactNode } from 'react';

export function StepTitle({ n, children }: { n: number; children: ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 text-lg font-bold text-ink">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink font-display text-sm text-white">
        {n}
      </span>
      {children}
    </h2>
  );
}
