import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/authOptions';
import LoginPage from './login/page';

export const dynamic = 'force-dynamic';

// The front door: someone already signed in goes straight to their bills,
// everyone else sees the login page.
export default async function Home() {
  const session = await getServerSession(authOptions);
  if (session?.user) {
    redirect((session.user as { role?: string }).role === 'admin' ? '/admin' : '/dashboard');
  }
  return <LoginPage />;
}
