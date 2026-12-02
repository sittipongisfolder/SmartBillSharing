import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import type { ReactNode } from 'react';
import { authOptions } from '@/lib/authOptions';
import AdminNav from '@/components/admin/AdminNav';

export const dynamic = 'force-dynamic';

// Every admin page is checked here, on the server, before any of it is sent.
// The role comes from the session, which re-reads the account on each request.
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login?callbackUrl=/admin');
  if ((session.user as { role?: string }).role !== 'admin') redirect('/dashboard');

  return (
    <div className="mx-auto max-w-6xl px-4 pt-5">
      <AdminNav />
      <div className="mt-5">{children}</div>
    </div>
  );
}
