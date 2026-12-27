import type { ReactNode } from 'react';
import { Wordmark } from './AppShell';

/** The top of a page a guest opens from a link: only the app's name, nothing to sign in to. */
export function GuestHeader() {
  return (
    <header className="border-b border-line bg-paper">
      <div className="mx-auto flex h-14 max-w-5xl items-center px-4">
        <Wordmark href="#" />
      </div>
    </header>
  );
}

/** The frame of the pages a guest opens from a link: the app's name and one column. */
export default function GuestFrame({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <GuestHeader />
      <main className="mx-auto max-w-xl px-4 py-6">{children}</main>
    </div>
  );
}
