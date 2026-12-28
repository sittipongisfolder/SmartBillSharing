'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChartBarIcon, ClipboardDocumentListIcon, ReceiptPercentIcon, UserGroupIcon } from '@heroicons/react/24/outline';

const ITEMS = [
  { href: '/admin', label: 'ภาพรวม', icon: ChartBarIcon, match: (p: string) => p === '/admin' },
  { href: '/admin/users', label: 'ผู้ใช้', icon: UserGroupIcon, match: (p: string) => p.startsWith('/admin/users') },
  { href: '/admin/bills', label: 'บิล', icon: ReceiptPercentIcon, match: (p: string) => p.startsWith('/admin/bills') },
  { href: '/admin/activity', label: 'บันทึกการใช้งาน', icon: ClipboardDocumentListIcon, match: (p: string) => p.startsWith('/admin/activity') },
];

export default function AdminNav() {
  const pathname = usePathname() ?? '/admin';
  return (
    <nav aria-label="เมนูผู้ดูแลระบบ" className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3">
      <span className="shrink-0 rounded-md bg-ink px-2 py-1 font-display text-xs font-bold text-white">ผู้ดูแลระบบ</span>
      <ul className="-mx-1 flex gap-0.5 sm:mx-0 sm:gap-1">
        {ITEMS.map((item) => {
          const active = item.match(pathname);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 font-display sm:px-3 text-[0.9375rem] font-semibold sm:min-h-10 ${
                  active ? 'bg-paper text-ink shadow-sm ring-1 ring-line' : 'text-ink-soft hover:text-ink'
                }`}
              >
                <Icon className="hidden h-5 w-5 sm:block" aria-hidden="true" />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
