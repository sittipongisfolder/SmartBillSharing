'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { Menu, MenuButton, MenuItem, MenuItems } from '@headlessui/react';
import {
  ArrowRightStartOnRectangleIcon,
  Cog6ToothIcon,
  HomeIcon,
  PlusIcon,
  ReceiptPercentIcon,
  UserGroupIcon,
} from '@heroicons/react/24/outline';
import type { ComponentType, ReactNode, SVGProps } from 'react';
import { Avatar } from '@/components/ui/Bits';
import { showsPhoneTabBar } from '@/lib/client/phoneNav';
import { announceSignOut } from '@/lib/client/sessionEnd';
import NotificationBell from './NotificationBell';

/** Pages a visitor sees without signing in: they get no navigation. */
const PUBLIC_PATHS = new Set(['/', '/login', '/register', '/forgot-password', '/reset-password', '/verify-email']);

function isGuestPath(pathname: string): boolean {
  return pathname.startsWith('/guest/') || pathname.startsWith('/i/');
}

type NavItem = {
  href: string;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Paths that also light this item up. */
  match: (pathname: string) => boolean;
};

const NAV: NavItem[] = [
  { href: '/dashboard', label: 'หน้าหลัก', icon: HomeIcon, match: (p) => p === '/dashboard' },
  {
    href: '/history',
    label: 'บิล',
    icon: ReceiptPercentIcon,
    match: (p) => p.startsWith('/history') || p.startsWith('/bills') || p.startsWith('/trips'),
  },
  { href: '/friends', label: 'เพื่อน', icon: UserGroupIcon, match: (p) => p.startsWith('/friends') },
  { href: '/settings', label: 'ตั้งค่า', icon: Cog6ToothIcon, match: (p) => p.startsWith('/settings') },
];

/** The app's name with a small torn receipt. */
export function Wordmark({ href = '/dashboard' }: { href?: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-2 rounded-md font-display text-lg font-bold text-ink">
      <svg viewBox="0 0 20 24" className="h-6 w-5" aria-hidden="true">
        <path d="M1 1h18v19l-3 3-3-3-3 3-3-3-3 3-3-3z" fill="#fb8c00" />
        <path d="M5 7h10M5 11h10M5 15h6" stroke="#16233b" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
      SmartBill
    </Link>
  );
}

function UserMenu({ name, isAdmin }: { name: string; isAdmin: boolean }) {
  return (
    <Menu as="div" className="relative">
      <MenuButton
        className="grid h-11 w-11 place-items-center rounded-lg hover:bg-table"
        aria-label={`เมนูบัญชีของ ${name}`}
      >
        <Avatar name={name} size="sm" />
      </MenuButton>
      <MenuItems
        anchor="bottom end"
        className="z-50 mt-1 w-56 rounded-xl border border-line bg-paper p-1 shadow-lg focus:outline-none"
      >
        <div className="border-b border-line-soft px-3 py-2">
          <p className="truncate font-display font-semibold text-ink">{name}</p>
          {isAdmin ? <p className="text-sm text-ink-soft">ผู้ดูแลระบบ</p> : null}
        </div>
        {/* An admin has no main menu, so their own settings and the admin pages are reached here. */}
        {isAdmin ? (
          <>
            <MenuItem>
              <Link href="/admin" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-ink data-[focus]:bg-table">
                <HomeIcon className="h-5 w-5" aria-hidden="true" />
                หน้าผู้ดูแลระบบ
              </Link>
            </MenuItem>
            <MenuItem>
              <Link href="/admin/account" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-ink data-[focus]:bg-table">
                <Cog6ToothIcon className="h-5 w-5" aria-hidden="true" />
                ตั้งค่าบัญชีของฉัน
              </Link>
            </MenuItem>
          </>
        ) : null}
        <MenuItem>
          <button
            type="button"
            onClick={() => {
                announceSignOut();
                void signOut({ callbackUrl: '/login' });
              }}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-owe data-[focus]:bg-owe-wash"
          >
            <ArrowRightStartOnRectangleIcon className="h-5 w-5" aria-hidden="true" />
            ออกจากระบบ
          </button>
        </MenuItem>
      </MenuItems>
    </Menu>
  );
}

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  const { data: session, status } = useSession();

  const bare = PUBLIC_PATHS.has(pathname) || isGuestPath(pathname);
  if (bare) return <>{children}</>;

  const user = session?.user as { name?: string | null; role?: string } | undefined;
  const name = user?.name ?? '';
  const isAdmin = user?.role === 'admin' || pathname.startsWith('/admin');
  const signedIn = status === 'authenticated';
  // Making a bill is a focus mode on a phone: the page has its own bottom bar.
  const tabBar = !isAdmin && showsPhoneTabBar(pathname);

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[80] focus:rounded-lg focus:bg-ink focus:px-3 focus:py-2 focus:text-white"
      >
        ข้ามไปที่เนื้อหา
      </a>

      <header className="sticky top-0 z-40 border-b border-line bg-paper/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-2 px-4">
          <Wordmark href={isAdmin ? '/admin' : '/dashboard'} />

          {!isAdmin ? (
            <nav className="ml-6 hidden items-center gap-1 md:flex" aria-label="เมนูหลัก">
              {NAV.map((item) => {
                const active = item.match(pathname);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-10 items-center gap-1.5 rounded-lg px-3 font-display text-[0.9375rem] font-semibold ${
                      active ? 'bg-table text-ink' : 'text-ink-soft hover:text-ink'
                    }`}
                  >
                    <Icon className="h-5 w-5" aria-hidden="true" />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          ) : null}

          <div className="ml-auto flex items-center gap-1">
            {!isAdmin ? (
              <Link href="/open-bill" className="btn btn-primary btn-sm mr-1 hidden md:inline-flex">
                <PlusIcon className="h-5 w-5" aria-hidden="true" />
                สร้างบิล
              </Link>
            ) : null}
            {signedIn && !isAdmin ? <NotificationBell /> : null}
            {signedIn ? <UserMenu name={name} isAdmin={isAdmin} /> : null}
          </div>
        </div>
      </header>

      {/* Room at the bottom for the phone's bar, so it never covers a page's last button. */}
      <div id="main" className={isAdmin ? 'pb-12' : tabBar ? 'pb-nav' : 'md:pb-12'}>
        {children}
      </div>

      {/* Phone: the same places within reach of a thumb, the new bill in the middle. */}
      {tabBar ? (
        <nav
          className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper pb-[env(safe-area-inset-bottom,0px)] md:hidden"
          aria-label="เมนูหลัก"
        >
          <ul className="mx-auto grid max-w-md grid-cols-5">
            {[NAV[0], NAV[1], null, NAV[2], NAV[3]].map((item) => {
              if (!item) {
                const active = pathname.startsWith('/open-bill');
                return (
                  <li key="new">
                    <Link
                      href="/open-bill"
                      aria-current={active ? 'page' : undefined}
                      className="flex min-h-14 flex-col items-center justify-end gap-0.5 pb-1.5 text-xs font-semibold text-ink"
                    >
                      <span className="-mt-5 grid h-12 w-12 place-items-center rounded-full bg-saffron shadow-md ring-4 ring-paper">
                        <PlusIcon className="h-7 w-7" aria-hidden="true" />
                      </span>
                      สร้างบิล
                    </Link>
                  </li>
                );
              }
              const active = item.match(pathname);
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-semibold ${
                      active ? 'text-ink' : 'text-ink-faint'
                    }`}
                  >
                    <Icon className="h-6 w-6" aria-hidden="true" />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </>
  );
}
