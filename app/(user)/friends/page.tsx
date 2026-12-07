'use client';

import { useCallback, useEffect, useState } from 'react';
import { MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { Avatar, EmptyState, PageHeader, Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { MIN_SEARCH_LENGTH, useUserSearch } from '@/lib/client/useUserSearch';

interface Person {
  _id: string;
  name: string;
  email: string;
}

type TabType = 'friends' | 'requests' | 'search';

function PersonRow({ person, children }: { person: Person; children?: React.ReactNode }) {
  return (
    <li className="flex min-h-16 items-center gap-3 py-2">
      <Avatar name={person.name} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink">{person.name}</p>
        <p className="truncate text-sm text-ink-soft">{person.email}</p>
      </div>
      <div className="flex shrink-0 gap-2">{children}</div>
    </li>
  );
}

export default function FriendsPage() {
  const { toast, confirm } = useFeedback();
  const [tab, setTab] = useState<TabType>('friends');
  const [friends, setFriends] = useState<Person[]>([]);
  const [incoming, setIncoming] = useState<Person[]>([]);
  const [outgoing, setOutgoing] = useState<Person[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const search = useUserSearch(tab === 'search' ? query : '');

  const load = useCallback(async () => {
    try {
      const [list, requests] = await Promise.all([
        api<{ friends?: Person[] }>('/api/friends/list'),
        api<{ incoming?: Person[]; outgoing?: Person[] }>('/api/friends/requests'),
      ]);
      setFriends(list.friends ?? []);
      setIncoming(requests.incoming ?? []);
      setOutgoing(requests.outgoing ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (id: string, call: () => Promise<unknown>, done: string) => {
    setBusyId(id);
    try {
      await call();
      toast.ok(done);
      await load();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusyId(null);
    }
  };

  const sendRequest = (person: Person) =>
    act(
      person._id,
      async () => {
        await api('/api/friends/request', { method: 'POST', json: { targetUserId: person._id } });
        search.patch(person._id, { friendStatus: 'request-sent' });
      },
      `ส่งคำขอถึง ${person.name} แล้ว`,
    );

  const cancelRequest = (person: Person) =>
    act(
      person._id,
      () => api('/api/friends/request', { method: 'DELETE', json: { targetUserId: person._id } }),
      'ยกเลิกคำขอแล้ว',
    );

  const accept = (person: Person) =>
    act(
      person._id,
      () => api('/api/friends/accept', { method: 'POST', json: { fromUserId: person._id } }),
      `${person.name} เป็นเพื่อนของคุณแล้ว`,
    );

  const reject = (person: Person) =>
    act(person._id, () => api('/api/friends/reject', { method: 'POST', json: { fromUserId: person._id } }), 'ปฏิเสธคำขอแล้ว');

  const remove = async (person: Person) => {
    const yes = await confirm({
      title: `ลบ ${person.name} ออกจากเพื่อน?`,
      body: 'บิลที่มีกันอยู่แล้วไม่เปลี่ยน แต่ต้องส่งคำขอใหม่ถ้าอยากเป็นเพื่อนอีกครั้ง',
      confirmText: 'ลบเพื่อน',
      danger: true,
    });
    if (!yes) return;
    await act(
      person._id,
      () => api('/api/friends/remove', { method: 'POST', json: { friendUserId: person._id } }),
      `ลบ ${person.name} ออกจากเพื่อนแล้ว`,
    );
  };

  const tabs: Array<[TabType, string]> = [
    ['friends', `เพื่อน (${friends.length})`],
    ['requests', incoming.length > 0 ? `คำขอ (${incoming.length})` : 'คำขอ'],
    ['search', 'หาเพื่อน'],
  ];

  return (
    <main className="mx-auto max-w-2xl px-4 pt-6">
      <PageHeader title="เพื่อน" lead="เพื่อนจะขึ้นเป็นตัวเลือกแรกตอนสร้างบิล และเห็นอีเมลของกันและกัน" />

      <div className="mb-4 flex gap-1 overflow-x-auto rounded-xl bg-paper p-1 ring-1 ring-line" role="tablist" aria-label="เพื่อน">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`min-h-11 flex-1 whitespace-nowrap rounded-lg px-3 sm:min-h-10 font-display text-[0.9375rem] font-semibold ${
              tab === key ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <section className="panel px-4 py-2">
        {loading ? (
          <div className="py-8 text-center">
            <Spinner />
          </div>
        ) : failed ? (
          <div className="my-3 note note-error">
            โหลดรายชื่อเพื่อนไม่สำเร็จ{' '}
            <button type="button" className="font-semibold underline" onClick={() => void load()}>
              ลองอีกครั้ง
            </button>
          </div>
        ) : tab === 'friends' ? (
          friends.length === 0 ? (
            <div className="py-3">
              <EmptyState
                title="ยังไม่มีเพื่อน"
                action={
                  <button type="button" className="btn btn-primary" onClick={() => setTab('search')}>
                    หาเพื่อน
                  </button>
                }
              >
                ค้นหาด้วยชื่อหรืออีเมล แล้วส่งคำขอเป็นเพื่อน
              </EmptyState>
            </div>
          ) : (
            <ul className="divide-y divide-line-soft">
              {friends.map((f) => (
                <PersonRow key={f._id} person={f}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busyId === f._id}
                    onClick={() => void remove(f)}
                  >
                    ลบ
                  </button>
                </PersonRow>
              ))}
            </ul>
          )
        ) : tab === 'requests' ? (
          incoming.length === 0 && outgoing.length === 0 ? (
            <p className="py-8 text-center text-ink-soft">ไม่มีคำขอที่รออยู่</p>
          ) : (
            <div className="py-2">
              {incoming.length > 0 ? (
                <>
                  <h2 className="mt-1 text-base font-bold text-ink">ขอเป็นเพื่อนกับคุณ</h2>
                  <ul className="divide-y divide-line-soft">
                    {incoming.map((p) => (
                      <PersonRow key={p._id} person={p}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyId === p._id}
                          onClick={() => void accept(p)}
                        >
                          รับ
                        </button>
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={busyId === p._id}
                          onClick={() => void reject(p)}
                        >
                          ปฏิเสธ
                        </button>
                      </PersonRow>
                    ))}
                  </ul>
                </>
              ) : null}
              {outgoing.length > 0 ? (
                <>
                  <h2 className={`text-base font-bold text-ink ${incoming.length > 0 ? 'mt-4' : 'mt-1'}`}>
                    คำขอที่คุณส่ง
                  </h2>
                  <ul className="divide-y divide-line-soft">
                    {outgoing.map((p) => (
                      <PersonRow key={p._id} person={p}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={busyId === p._id}
                          onClick={() => void cancelRequest(p)}
                        >
                          ยกเลิก
                        </button>
                      </PersonRow>
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          )
        ) : (
          <div className="py-3">
            <label htmlFor="friend-search" className="label">
              ค้นหาด้วยชื่อ หรือต้นอีเมล
            </label>
            <div className="relative">
              <MagnifyingGlassIcon
                className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint"
                aria-hidden="true"
              />
              <input
                id="friend-search"
                type="search"
                autoComplete="off"
                className="field pl-10"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <div className="mt-2" aria-live="polite">
              {query.trim().length < MIN_SEARCH_LENGTH ? (
                <p className="py-6 text-center text-ink-soft">พิมพ์อย่างน้อย {MIN_SEARCH_LENGTH} ตัวอักษร</p>
              ) : search.loading ? (
                <div className="py-6 text-center">
                  <Spinner label="กำลังค้นหา" />
                </div>
              ) : search.error ? (
                <p className="note note-error">{search.error}</p>
              ) : search.results.length === 0 ? (
                <p className="py-6 text-center text-ink-soft">ไม่พบใครที่ตรงกับ &ldquo;{query.trim()}&rdquo;</p>
              ) : (
                <ul className="divide-y divide-line-soft">
                  {search.results.map((u) => (
                    <PersonRow key={u._id} person={u}>
                      {u.friendStatus === 'friend' ? (
                        <span className="text-sm font-semibold text-paid">เพื่อนแล้ว</span>
                      ) : u.friendStatus === 'request-sent' ? (
                        <span className="text-sm text-ink-soft">ส่งคำขอแล้ว</span>
                      ) : u.friendStatus === 'request-received' ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busyId === u._id}
                          onClick={() => void accept(u)}
                        >
                          รับเป็นเพื่อน
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-quiet btn-sm"
                          disabled={busyId === u._id}
                          onClick={() => void sendRequest(u)}
                        >
                          ขอเป็นเพื่อน
                        </button>
                      )}
                    </PersonRow>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
