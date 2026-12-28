'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Avatar, Spinner } from '@/components/ui/Bits';
import { api } from '@/lib/client/api';

type Friend = { _id: string; name: string; email: string; friendStatus: string };

/** The person's friends to tick, for a trip: only friends can be put on one. */
export default function FriendPicker({ picked, onChange, hidden = [] }: { picked: string[]; onChange: (ids: string[], people: Array<{ _id: string; name: string }>) => void; hidden?: string[] }) {
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api<{ users: Friend[] }>('/api/users?scope=contacts')
      .then((data) => setFriends(data.users.filter((u) => u.friendStatus === 'friend')))
      .catch(() => setFailed(true));
  }, []);

  if (failed) return <p className="note note-error">โหลดรายชื่อเพื่อนไม่สำเร็จ ปิดแล้วเปิดใหม่อีกครั้ง</p>;
  if (!friends) return <Spinner />;
  const shown = friends.filter((f) => !hidden.includes(f._id));
  if (shown.length === 0) {
    return (
      <p className="text-ink-soft">
        {friends.length === 0 ? 'ยังไม่มีเพื่อนในแอป' : 'เพื่อนทุกคนอยู่ในทริปแล้ว'}{' '}
        <Link href="/friends" className="font-semibold text-ink underline underline-offset-4">
          หาเพื่อนเพิ่ม
        </Link>
      </p>
    );
  }
  return (
    <ul className="divide-y divide-line-soft">
      {shown.map((f) => (
        <li key={f._id}>
          <label className="flex min-h-14 cursor-pointer items-center gap-3">
            <Avatar name={f.name} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-ink">{f.name}</span>
              <span className="block truncate text-sm text-ink-soft">{f.email}</span>
            </span>
            <input
              type="checkbox"
              className="h-5 w-5 accent-[#16233b]"
              checked={picked.includes(f._id)}
              onChange={(e) => {
                const ids = e.target.checked ? [...picked, f._id] : picked.filter((id) => id !== f._id);
                onChange(ids, friends.filter((friend) => ids.includes(friend._id)).map(({ _id, name }) => ({ _id, name })));
              }}
            />
          </label>
        </li>
      ))}
    </ul>
  );
}
