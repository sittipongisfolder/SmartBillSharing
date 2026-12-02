'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CheckCircleIcon, ChevronRightIcon } from '@heroicons/react/24/solid';
import { api } from '@/lib/client/api';

type Item = { key: string; done: boolean; title: string; why: string; href: string; action: string };

const ACCOUNT_CHANGED = 'smartbill:account-changed';

/** Tells every checklist on the page to read the account again (after a save). */
export function announceAccountChanged() {
  window.dispatchEvent(new Event(ACCOUNT_CHANGED));
}

type Profile = { bank?: string; bankAccountNumber?: string; promptPayPhone?: string };

/**
 * What is still missing from the account for splitting bills to work well,
 * each with what it is for and a link straight to where it is set. Hidden
 * once everything is done. A part whose request failed is left out rather
 * than shown as missing, so nobody is asked to set up what they already have.
 */
export default function AccountChecklist() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(ACCOUNT_CHANGED, bump);
    return () => window.removeEventListener(ACCOUNT_CHANGED, bump);
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([
      api<{ profile: Profile }>('/api/account/profile').catch(() => null),
      api<{ linked: boolean }>('/api/line/status').catch(() => null),
      api<{ friends?: unknown[] }>('/api/friends/list').catch(() => null),
    ]).then(([profile, line, friends]) => {
      if (!alive) return;
      const p = profile?.profile ?? {};
      const all: (Item & { known: boolean })[] = [
        {
          key: 'bank',
          done: !!p.bank && !!p.bankAccountNumber,
          title: 'บัญชีรับเงิน',
          why: 'เพื่อนต้องรู้ว่าจะโอนเงินเข้าบัญชีไหน และระบบใช้ตรวจสลิป',
          href: '/settings#profile',
          action: 'ใส่บัญชี',
          known: profile !== null,
        },
        {
          key: 'promptpay',
          done: !!p.promptPayPhone,
          title: 'เบอร์พร้อมเพย์',
          why: 'หน้าจ่ายเงินจะมี QR ให้เพื่อนสแกนจ่ายได้ทันที ไม่ต้องพิมพ์เลขบัญชี',
          href: '/settings#profile',
          action: 'ใส่เบอร์',
          known: profile !== null,
        },
        {
          key: 'line',
          done: !!line?.linked,
          title: 'แจ้งเตือนทาง LINE',
          why: 'รู้ทันทีเมื่อเพื่อนจ่าย หรือมีคนเพิ่มคุณในบิล',
          href: '/settings#notifications',
          action: 'เชื่อม LINE',
          known: line !== null,
        },
        {
          key: 'friends',
          done: (friends?.friends?.length ?? 0) > 0,
          title: 'เพื่อน',
          why: 'เพิ่มเพื่อนเข้าบิลได้ในแตะเดียว',
          href: '/friends',
          action: 'หาเพื่อน',
          known: friends !== null,
        },
      ];
      setItems(all.filter((i) => i.known));
    });
    return () => {
      alive = false;
    };
  }, [version]);

  if (!items || items.length === 0) return null;
  const left = items.filter((i) => !i.done);
  if (left.length === 0) return null;

  return (
    <section className="panel p-4" aria-labelledby="checklist-title">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="checklist-title" className="font-bold text-ink">
          ตั้งค่าให้พร้อมหารบิล
        </h2>
        <span className="amount text-sm text-ink-soft">
          {items.length - left.length}/{items.length}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-table" aria-hidden="true">
        <div className="h-full rounded-full bg-paid" style={{ width: `${((items.length - left.length) / items.length) * 100}%` }} />
      </div>
      <ul className="mt-3 divide-y divide-line-soft">
        {items.map((item) =>
          item.done ? (
            <li key={item.key} className="flex items-center gap-3 py-2.5 text-ink-soft">
              <CheckCircleIcon className="h-5 w-5 shrink-0 text-paid" aria-hidden="true" />
              <span className="flex-1">
                {item.title} <span className="sr-only">(เรียบร้อย)</span>
              </span>
            </li>
          ) : (
            <li key={item.key}>
              <Link href={item.href} className="flex items-center gap-3 py-2.5">
                <span className="h-5 w-5 shrink-0 rounded-full border-2 border-line" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-ink">{item.title}</span>
                  <span className="block text-sm text-ink-soft">{item.why}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-sm font-semibold text-ink">
                  {item.action}
                  <ChevronRightIcon className="h-4 w-4" aria-hidden="true" />
                </span>
              </Link>
            </li>
          ),
        )}
      </ul>
    </section>
  );
}
