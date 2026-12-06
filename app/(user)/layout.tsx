import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import type { ReactNode } from 'react';
import { authOptions } from '@/lib/authOptions';

export const dynamic = 'force-dynamic';

// The pages of a User (dashboard, history, friends, settings, open-bill,
// bills) are checked here, on the server, before any of them is sent. The role
// comes from the session, which re-reads the account on each request, so a
// role changed since sign-in counts at once. The middleware only checks that
// the visitor is signed in: it reads the cookie, which can be stale.
export default async function UserLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/login');
  if ((session.user as { role?: string }).role === 'admin') redirect('/admin');
  return children;
}
