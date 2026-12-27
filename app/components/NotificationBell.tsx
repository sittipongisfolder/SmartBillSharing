'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BellIcon } from '@heroicons/react/24/outline';
import { Sheet } from '@/components/ui/Sheet';
import { Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { navigateGuarded } from '@/lib/client/unsavedGuard';
import { timeAgo } from '@/lib/dates';

type NotificationItem = {
  _id: string;
  type: string;
  title: string;
  message: string;
  href?: string;
  isRead: boolean;
  createdAt: string;
  fromUserId?: string;
  friendRequestStatus?: 'pending' | 'accepted' | 'rejected';
};

type ListResponse = { ok: true; items: NotificationItem[]; unreadCount: number };
type Filter = 'unread' | 'all';

/** How often the unread count is refreshed while the page is in view. */
const REFRESH_MS = 60_000;

export default function NotificationBell() {
  const router = useRouter();
  const { toast, confirm } = useFeedback();

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('unread');
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async (which: Filter, quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const data = await api<ListResponse>(`/api/notifications?filter=${which}&limit=20`);
      setItems(data.items);
      setUnreadCount(data.unreadCount);
      setFailed(false);
    } catch {
      // A failed background refresh keeps what is on screen.
      if (!quiet) setFailed(true);
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  // The count on the bell, kept fresh while the tab is visible.
  useEffect(() => {
    void load(filter, true);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(filter, true);
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load, filter]);

  useEffect(() => {
    if (open) void load(filter);
  }, [open, filter, load]);

  const openItem = async (item: NotificationItem) => {
    if (!item.isRead) {
      try {
        await api('/api/notifications/mark-read', { method: 'POST', json: { ids: [item._id] } });
        setUnreadCount((n) => Math.max(0, n - 1));
      } catch {
        // Reading the notification matters more than marking it.
      }
    }
    if (item.href) {
      // A page with unsaved changes asks first, as a link does; on "stay" the sheet stays open.
      if (navigateGuarded(item.href, (url) => router.push(url))) setOpen(false);
      else void load(filter, true); // "stay": the item was marked read, so show it so
    } else {
      void load(filter, true);
    }
  };

  const clearAll = async () => {
    const yes = await confirm({
      title: 'ลบการแจ้งเตือนทั้งหมด?',
      body: 'การแจ้งเตือนที่ลบแล้วเรียกคืนไม่ได้',
      confirmText: 'ลบทั้งหมด',
      danger: true,
    });
    if (!yes) return;
    try {
      await api('/api/notifications/clear', { method: 'POST' });
      toast.ok('ลบการแจ้งเตือนทั้งหมดแล้ว');
      await load(filter);
    } catch (error) {
      toast.error(errorText(error));
    }
  };

  const answerFriendRequest = async (item: NotificationItem, accept: boolean) => {
    setBusyId(item._id);
    try {
      await api(accept ? '/api/friends/accept' : '/api/friends/reject', {
        method: 'POST',
        json: { fromUserId: item.fromUserId, notificationId: item._id },
      });
      toast.ok(accept ? 'รับเป็นเพื่อนแล้ว' : 'ปฏิเสธคำขอแล้ว');
      await load(filter, true);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="relative grid h-11 w-11 place-items-center rounded-lg text-ink hover:bg-table"
        aria-label={unreadCount > 0 ? `การแจ้งเตือน ยังไม่ได้อ่าน ${unreadCount} รายการ` : 'การแจ้งเตือน'}
      >
        <BellIcon className="h-6 w-6" aria-hidden="true" />
        {unreadCount > 0 ? (
          <span className="amount absolute right-1 top-1 grid h-[1.15rem] min-w-[1.15rem] place-items-center rounded-full bg-owe px-1 text-[0.6875rem] font-bold text-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        ) : null}
      </button>

      <Sheet open={open} onClose={() => setOpen(false)} title="การแจ้งเตือน">
        <div className="flex items-center justify-between gap-3">
          <div className="inline-flex rounded-lg bg-table p-1" role="tablist" aria-label="ตัวกรองการแจ้งเตือน">
            {(
              [
                ['unread', 'ยังไม่ได้อ่าน'],
                ['all', 'ทั้งหมด'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                onClick={() => setFilter(key)}
                className={`min-h-11 rounded-md px-3 text-sm font-semibold sm:min-h-9 ${
                  filter === key ? 'bg-paper text-ink shadow-sm' : 'text-ink-soft'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {items.length > 0 ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearAll}>
              ลบทั้งหมด
            </button>
          ) : null}
        </div>

        <div className="mt-3">
          {loading ? (
            <div className="py-8 text-center">
              <Spinner />
            </div>
          ) : failed ? (
            <div className="note note-error">
              โหลดการแจ้งเตือนไม่สำเร็จ{' '}
              <button type="button" className="font-semibold underline" onClick={() => void load(filter)}>
                ลองอีกครั้ง
              </button>
            </div>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-ink-soft">
              {filter === 'unread' ? 'อ่านครบทุกรายการแล้ว' : 'ยังไม่มีการแจ้งเตือน'}
            </p>
          ) : (
            <ul className="divide-y divide-line-soft">
              {items.map((item) => {
                const isPendingRequest =
                  item.type === 'FRIEND_REQUEST' && (item.friendRequestStatus ?? 'pending') === 'pending';
                return (
                  <li key={item._id} className="py-3">
                    <button
                      type="button"
                      onClick={() => void openItem(item)}
                      className="flex w-full items-start gap-3 rounded-lg text-left"
                    >
                      <span
                        className={`mt-2 h-2 w-2 shrink-0 rounded-full ${item.isRead ? 'bg-transparent' : 'bg-saffron'}`}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className={`block ${item.isRead ? 'font-medium' : 'font-semibold'} text-ink`}>
                          {item.title}
                          {!item.isRead ? <span className="sr-only"> (ยังไม่ได้อ่าน)</span> : null}
                        </span>
                        <span className="mt-0.5 block whitespace-pre-line break-words text-sm text-ink-soft">
                          {item.message}
                        </span>
                        <span className="mt-1 block text-xs text-ink-faint">{timeAgo(item.createdAt)}</span>
                      </span>
                    </button>

                    {isPendingRequest ? (
                      <div className="ml-5 mt-2 flex gap-2">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyId === item._id}
                          onClick={() => void answerFriendRequest(item, true)}
                        >
                          รับเป็นเพื่อน
                        </button>
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={busyId === item._id}
                          onClick={() => void answerFriendRequest(item, false)}
                        >
                          ปฏิเสธ
                        </button>
                      </div>
                    ) : item.type === 'FRIEND_REQUEST' && item.friendRequestStatus ? (
                      <p className="ml-5 mt-1 text-sm text-ink-soft">
                        {item.friendRequestStatus === 'accepted' ? 'รับเป็นเพื่อนแล้ว' : 'ปฏิเสธแล้ว'}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Sheet>
    </>
  );
}
