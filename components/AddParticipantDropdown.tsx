'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { Avatar, Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { MIN_SEARCH_LENGTH, useUserSearch } from '@/lib/client/useUserSearch';

interface User {
  _id: string;
  name: string;
  email: string;
}

interface AddParticipantDropdownProps {
  isOpen: boolean;
  onClose: () => void;
  onAddParticipant: (user: User) => void;
  selectedUserIds: Set<string>;
  currentUserEmail?: string | null;
}

type TabType = 'friends' | 'search';

/** Choosing who joins a bill: friends first, anyone else by search. */
export function AddParticipantDropdown({
  isOpen,
  onClose,
  onAddParticipant,
  selectedUserIds,
  currentUserEmail,
}: AddParticipantDropdownProps) {
  const { toast } = useFeedback();
  const [activeTab, setActiveTab] = useState<TabType>('friends');
  const [friends, setFriends] = useState<User[]>([]);
  const [friendsLoading, setFriendsLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const search = useUserSearch(activeTab === 'search' ? query : '');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setFriendsLoading(true);
    // Friends and anyone already on one of the owner's bills: the people the
    // server lets onto a bill (lib/billParticipants.ts addableUserIds).
    api<{ users?: User[]; meId?: string }>('/api/users?scope=contacts')
      .then((data) => {
        if (!cancelled) setFriends((data.users ?? []).filter((u) => u._id !== data.meId));
      })
      .catch(() => {
        if (!cancelled) setFriends([]);
      })
      .finally(() => {
        if (!cancelled) setFriendsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (activeTab === 'search' && isOpen) searchRef.current?.focus();
  }, [activeTab, isOpen]);

  const availableFriends = useMemo(
    () => friends.filter((f) => !selectedUserIds.has(f._id) && f.email !== currentUserEmail),
    [friends, selectedUserIds, currentUserEmail],
  );

  const results = search.results.filter((u) => !selectedUserIds.has(u._id));

  const sendRequest = async (userId: string) => {
    setSendingTo(userId);
    try {
      await api('/api/friends/request', { method: 'POST', json: { targetUserId: userId } });
      search.patch(userId, { friendStatus: 'request-sent' });
      toast.ok('ส่งคำขอเป็นเพื่อนแล้ว');
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setSendingTo(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="panel mt-2 p-3">
      <div className="inline-flex rounded-lg bg-table p-1" role="tablist" aria-label="วิธีเลือกผู้ร่วมบิล">
        {(
          [
            ['friends', `เพื่อนและคนที่เคยหารด้วย (${availableFriends.length})`],
            ['search', 'ค้นหาคนอื่น'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            onClick={() => setActiveTab(key)}
            className={`min-h-9 rounded-md px-3 text-sm font-semibold ${
              activeTab === key ? 'bg-paper text-ink shadow-sm' : 'text-ink-soft'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-3">
        {activeTab === 'friends' ? (
          friendsLoading ? (
            <div className="py-4 text-center">
              <Spinner />
            </div>
          ) : availableFriends.length === 0 ? (
            <p className="py-4 text-center text-ink-soft">
              {friends.length === 0 ? 'ยังไม่มีเพื่อน ค้นหาด้วยชื่อหรืออีเมลได้ที่แท็บ "ค้นหาคนอื่น"' : 'เพิ่มเพื่อนทุกคนแล้ว'}
            </p>
          ) : (
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {availableFriends.map((friend) => (
                <li key={friend._id}>
                  <button
                    type="button"
                    onClick={() => onAddParticipant(friend)}
                    className="flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-table"
                  >
                    <Avatar name={friend.name} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-ink">{friend.name}</span>
                      <span className="block truncate text-xs text-ink-soft">{friend.email}</span>
                    </span>
                    <span className="text-sm font-semibold text-ink">เพิ่ม</span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : (
          <div>
            <label htmlFor="participant-search" className="sr-only">
              ค้นหาด้วยชื่อหรืออีเมล
            </label>
            <div className="relative">
              <MagnifyingGlassIcon
                className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint"
                aria-hidden="true"
              />
              <input
                ref={searchRef}
                id="participant-search"
                type="search"
                autoComplete="off"
                placeholder="ชื่อ หรือต้นอีเมล"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="field pl-10"
              />
            </div>

            <div className="mt-2 max-h-64 overflow-y-auto" aria-live="polite">
              {query.trim().length < MIN_SEARCH_LENGTH ? (
                <p className="py-4 text-center text-ink-soft">พิมพ์อย่างน้อย {MIN_SEARCH_LENGTH} ตัวอักษร</p>
              ) : search.loading ? (
                <div className="py-4 text-center">
                  <Spinner label="กำลังค้นหา" />
                </div>
              ) : search.error ? (
                <p className="note note-error">{search.error}</p>
              ) : results.length === 0 ? (
                <p className="py-4 text-center text-ink-soft">ไม่พบใครที่ชื่อหรืออีเมลขึ้นต้นด้วย &ldquo;{query.trim()}&rdquo;</p>
              ) : (
                <ul className="space-y-1">
                  <li className="px-2 pb-1 text-xs text-ink-soft">
                    เพิ่มเข้าบิลได้เมื่อเป็นเพื่อนกันแล้ว หรือเคยอยู่ในบิลของคุณ ถ้ายังไม่ใช่ ใช้ปุ่ม &ldquo;เพิ่ม Guest&rdquo; แล้วส่งลิงก์ให้แทนได้
                  </li>
                  {results.map((user) => (
                    <li key={user._id} className="flex min-h-12 items-center gap-3 rounded-lg px-2">
                      <Avatar name={user.name} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-ink">{user.name}</span>
                        <span className="block truncate text-xs text-ink-soft">{user.email}</span>
                      </span>
                      {/* The server checks the same rule: a friend, or someone already on one of your bills. */}
                      {user.friendStatus === 'friend' || friends.some((f) => f._id === user._id) ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          onClick={() => onAddParticipant({ _id: user._id, name: user.name, email: user.email })}
                        >
                          เพิ่ม
                        </button>
                      ) : user.friendStatus === 'none' ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={sendingTo === user._id}
                          onClick={() => void sendRequest(user._id)}
                        >
                          ขอเป็นเพื่อน
                        </button>
                      ) : (
                        <span className="text-xs text-ink-soft">
                          {user.friendStatus === 'request-sent' ? 'รอตอบรับ' : 'รอคุณตอบรับในหน้าเพื่อน'}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 flex justify-end border-t border-line-soft pt-3">
        <button type="button" className="btn btn-quiet btn-sm" onClick={onClose}>
          เสร็จ
        </button>
      </div>
    </div>
  );
}
