'use client';

import { useSession } from 'next-auth/react';
import { Avatar } from '@/components/ui/Bits';
import { PasswordSection, SessionsBlock } from '@/components/account/SecurityBlocks';

// An Admin's own account: security only. Name and email come from the session
// (read-only); there is no payout account, notification or checklist here,
// because an Admin does not split bills (docs/adr/0001).
export default function AdminAccountPage() {
  const { data: session } = useSession();
  const name = session?.user?.name ?? '';
  const email = session?.user?.email ?? '';

  return (
    <main className="mx-auto max-w-2xl space-y-5">
      <h1 className="text-2xl font-bold text-ink">บัญชีของฉัน</h1>
      <div className="flex items-center gap-4">
        <Avatar name={name} size="lg" />
        <div className="min-w-0">
          <p className="truncate font-display text-xl font-bold text-ink">{name}</p>
          <p className="truncate text-ink-soft">{email}</p>
        </div>
      </div>
      <section id="security" className="panel p-5" aria-labelledby="security-title">
        <h2 id="security-title" className="text-lg font-bold text-ink">
          ความปลอดภัย
        </h2>
        <div className="mt-4">
          <h3 className="mb-3 font-display font-semibold text-ink">เปลี่ยนรหัสผ่าน</h3>
          <PasswordSection />
          <SessionsBlock />
        </div>
      </section>
    </main>
  );
}
