'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import OwnPlacesSheet from '@/components/lunch/OwnPlacesSheet';
import ResultReceipt, { type TurnLine } from '@/components/lunch/ResultReceipt';
import WhereCard from '@/components/lunch/WhereCard';
import FriendPicker from '@/components/trip/FriendPicker';
import { PageHeader, Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { Sheet } from '@/components/ui/Sheet';
import { api, errorText } from '@/lib/client/api';
import { lastPoint, NEARBY_ERROR_TEXT, NearbyError, nearbyShops, rememberPoint, type Where } from '@/lib/client/lunch/nearby';
import { DISTANCES, distanceText, drawSome, pickOne, poolOf, statsText, type Distance, type Shop } from '@/lib/lunch/pick';
import { mapLinkOf } from '@/lib/lunch/place';
import type { RoundSummary } from '@/lib/lunch/rounds';
import type { LunchView, TurnView } from '@/lib/lunch/store';

type Person = { _id: string; name: string };
/** How many shops of the pool are listed before "and N more". */
const SHOWN = 6;

/** A choice the person made before, kept on this device; `fallback` where there is none or storage is off. */
function kept<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function keep(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Remembered for this visit only.
  }
}

export default function LunchPage() {
  const router = useRouter();
  const { toast } = useFeedback();
  const { data: session } = useSession();
  const myName = (session?.user?.name ?? '').split(/\s+/)[0] || 'คุณ';
  const myId = (session?.user as { id?: string } | undefined)?.id ?? '';

  const [view, setView] = useState<LunchView | null>(null);
  const [failed, setFailed] = useState('');
  const [where, setWhere] = useState<Where | null>(null);
  const [asking, setAsking] = useState(false);
  const [nearby, setNearby] = useState<Shop[]>([]);
  const [mapState, setMapState] = useState<'idle' | 'loading' | 'ok' | string>('idle');
  /** Raised by "ลองอีกครั้ง": the map is asked again for the same place. */
  const [mapTry, setMapTry] = useState(0);
  const [distance, setDistance] = useState<Distance>(500);
  const [skipRecent, setSkipRecent] = useState(true);
  const [removed, setRemoved] = useState<string[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [sheet, setSheet] = useState<'people' | 'places' | null>(null);
  const [payer, setPayer] = useState<TurnLine | null>(null);
  const [rounds, setRounds] = useState<RoundSummary[]>([]);
  /** The shops this round gave, the newest last. */
  const [round, setRound] = useState<Shop[]>([]);
  const [saving, setSaving] = useState(false);
  /** The person has chosen people on this visit: what the device remembered no longer applies. */
  const chose = useRef(false);

  const load = useCallback(async () => {
    try {
      setView(await api<LunchView>('/api/lunch'));
      setFailed('');
    } catch (e) {
      setFailed(errorText(e));
    }
  }, []);

  useEffect(() => void load(), [load]);
  // The shared rounds this person is on. Without them the page works as it did.
  useEffect(() => {
    api<{ rounds: RoundSummary[] }>('/api/lunch/rounds')
      .then((data) => setRounds(data.rounds))
      .catch(() => undefined);
  }, []);

  // What this device remembers of this account, read once it is known: the server knows none of it.
  useEffect(() => {
    if (!myId) return;
    let stale = false;
    setWhere(lastPoint(myId));
    const far = kept<number>('lunch:distance', 500);
    setDistance(DISTANCES.find((d) => d === far) ?? 500);
    const before = kept<Person[]>(`lunch:people:${myId}`, []);
    const usable = Array.isArray(before) ? before.filter((p) => typeof p?._id === 'string' && typeof p?.name === 'string').slice(0, 20) : [];
    if (usable.length === 0) return;
    // Only those who are still friends: a draft with anybody else on it is refused.
    api<{ users: Array<Person & { friendStatus: string }> }>('/api/users?scope=contacts')
      .then(({ users }) => {
        if (stale || chose.current) return;
        setPeople(users.filter((user) => user.friendStatus === 'friend' && usable.some((p) => p._id === user._id)).map(({ _id, name }) => ({ _id, name })));
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [myId]);

  useEffect(() => {
    if (!where) return;
    let stale = false;
    // The shops of the place before are not of this one: nothing of them is spun while the answer comes.
    setNearby([]);
    setMapState('loading');
    nearbyShops(where, distance)
      .then((shops) => {
        if (stale) return;
        setNearby(shops);
        setMapState('ok');
      })
      .catch((e) => {
        if (stale) return;
        setNearby([]);
        setMapState(NEARBY_ERROR_TEXT[e instanceof NearbyError ? e.kind : 'failed']);
      });
    return () => {
      stale = true;
    };
  }, [where, distance, mapTry]);

  // Whose turn it is to pay, for the people chosen: asked when they change, shown on the result.
  const withIds = people.map((p) => p._id).join(',');
  useEffect(() => {
    setPayer(null);
    if (!withIds || !myId) return;
    let stale = false;
    api<{ turn: TurnView }>(`/api/lunch/turn?with=${withIds}`)
      .then(({ turn }) => {
        if (stale || !turn) return;
        const nameOf = (id: string) => (id === myId ? 'คุณ' : (turn.names[id] ?? 'เพื่อน'));
        setPayer({ names: turn.turn.map(nameOf), paid: turn.people.map((p) => ({ name: nameOf(p.userId), times: p.paid })) });
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [withIds, myId]);

  const { pool, skipped } = useMemo(
    () => poolOf({ nearby, own: view?.places ?? [], maxM: distance, skipRecent, recentKeys: view?.recentKeys ?? [], removedKeys: removed }),
    [nearby, view, distance, skipRecent, removed],
  );
  const current = round.at(-1) ?? null;

  const spin = () => {
    // Not the same shop twice in a round, until every shop has had its turn.
    const fresh = pool.filter((shop) => !round.some((seen) => seen.key === shop.key));
    const picked = pickOne(fresh.length > 0 ? fresh : pool.filter((shop) => shop.key !== current?.key));
    if (!picked) return;
    setRound((seen) => [...seen.filter((shop) => shop.key !== picked.key), picked]);
    window.scrollTo({ top: 0 });
  };

  const go = async (shop: Shop) => {
    setSaving(true);
    try {
      const { key, name, lat, lon, mapUrl } = shop;
      await api('/api/bills/draft', {
        method: 'POST',
        json: { splitType: 'equal', title: name, participants: people.map((p) => ({ kind: 'user', userId: p._id, name: p.name })), place: { key, name, lat, lon, mapUrl } },
      });
      toast.ok(`เก็บ ${name} เป็นบิลร่างแล้ว กินเสร็จถ่ายใบเสร็จได้จากหน้าหลัก`);
      router.push('/dashboard');
    } catch (e) {
      toast.error(errorText(e));
      setSaving(false);
    }
  };

  /** Shares a round: a short list drawn from the pool, for the friends chosen to strike from. */
  const invite = async () => {
    setSaving(true);
    try {
      // Without the distances: with the shops' positions they would tell everyone on the round where this person stands.
      const shops = drawSome(pool, 8).map(({ key, name, kind, lat, lon, mapUrl }) => ({ key, name, kind, lat, lon, mapUrl }));
      const { roundId } = await api<{ roundId: string }>('/api/lunch/rounds', { method: 'POST', json: { people: people.map((p) => p._id), shops } });
      router.push(`/lunch/rounds/${roundId}`);
    } catch (e) {
      toast.error(errorText(e));
      setSaving(false);
    }
  };

  const useWhere = (found: Where) => {
    rememberPoint(myId, found);
    setWhere(found);
    setAsking(false);
    setRemoved([]);
  };

  if (!view) {
    return (
      <main className="mx-auto max-w-xl px-4 pt-6">
        {failed ? (
          <div className="note note-error">
            {failed}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void load()}>
              ลองอีกครั้ง
            </button>
          </div>
        ) : (
          <div className="py-16 text-center">
            <Spinner label="กำลังโหลดร้าน" />
          </div>
        )}
      </main>
    );
  }

  if (current) {
    const earlier = round.slice(0, -1).reverse();
    return (
      <main className="mx-auto max-w-md space-y-3 px-4 pt-3">
        <button type="button" className="inline-flex min-h-11 items-center underline underline-offset-4" onClick={() => setRound([])}>
          กลับไปเลือกคนและระยะ
        </button>
        <ResultReceipt key={`${current.key}:${round.length}`} shop={current} stats={view.stats[current.key]} turn={round.length} people={[myName, ...people.map((p) => p.name)]} payer={payer} />
        <button type="button" className="btn btn-primary btn-block" disabled={saving} onClick={() => void go(current)}>
          {saving ? 'กำลังเก็บ…' : 'ไปร้านนี้ เก็บเป็นบิลร่าง'}
        </button>
        <div className="grid grid-cols-2 gap-2.5">
          <button type="button" className="btn btn-quiet" disabled={saving || pool.length < 2} onClick={spin}>
            สุ่มใหม่
          </button>
          <a href={mapLinkOf(current)} target="_blank" rel="noreferrer" className="btn btn-quiet">
            เปิด Google Maps
          </a>
        </div>
        {earlier.length > 0 ? (
          <section className="panel px-4 py-2.5" aria-labelledby="earlier-title">
            <h2 id="earlier-title" className="text-sm text-ink-soft">
              ออกไปแล้วรอบนี้ เปลี่ยนใจกลับไปเลือกได้
            </h2>
            <ul>
              {earlier.map((shop) => (
                <li key={shop.key} className="flex min-h-11 items-center justify-between gap-3">
                  <span className="min-w-0 truncate font-semibold text-ink">
                    {shop.name} {shop.distanceM === undefined ? null : <span className="font-normal text-ink-soft">{distanceText(shop.distanceM)}</span>}
                  </span>
                  <button type="button" className="shrink-0 text-[0.9375rem] font-semibold underline underline-offset-4" disabled={saving} onClick={() => void go(shop)}>
                    เอาร้านนี้แทน
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-xl px-4 pt-3">
      <Link href="/dashboard" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
        กลับหน้าหลัก
      </Link>
      <PageHeader title="กินไหนดี" lead="เลือกคน กดสุ่ม แล้วใบเสร็จจะบอกว่าไปร้านไหน" />
      <div className="space-y-3">
        {rounds.length > 0 ? (
          <section className="panel px-4 py-2.5" aria-labelledby="rounds-title">
            <h2 id="rounds-title" className="font-display text-[1.0625rem] font-bold text-ink">
              รอบที่ชวนกันอยู่
            </h2>
            <ul className="divide-y divide-line-soft">
              {rounds.map((round) => (
                <li key={round._id}>
                  <Link href={`/lunch/rounds/${round._id}`} className="flex min-h-14 items-center justify-between gap-3 py-1.5">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-ink">{round.mine ? 'รอบของคุณ' : `รอบของ ${round.makerName}`}</span>
                      <span className="block truncate text-sm text-ink-soft">
                        {round.result ? `ได้ร้านแล้ว: ${round.result}` : `${round.shops} ร้าน ตัดไปแล้ว ${round.struck} ร้าน`}
                      </span>
                    </span>
                    <span className="shrink-0 text-[0.9375rem] font-semibold underline underline-offset-4">{round.result ? 'ดูผล' : 'ไปตัดร้าน'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="panel px-4 py-3" aria-labelledby="who-title">
          <h2 id="who-title" className="mb-2 font-display text-[1.0625rem] font-bold text-ink">
            ไปกับใคร
          </h2>
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex h-11 items-center rounded-full bg-ink px-3.5 font-medium text-white">{myName} (คุณ)</span>
            {people.map((p) => (
              <span key={p._id} className="inline-flex h-11 max-w-full items-center rounded-full bg-ink px-3.5 font-medium text-white">
                <span className="truncate">{p.name}</span>
              </span>
            ))}
            <button type="button" className="h-11 rounded-full border border-line-strong bg-paper px-3.5 font-medium text-ink" onClick={() => setSheet('people')}>
              {people.length > 0 ? 'แก้คน' : 'เพิ่มคน'}
            </button>
          </div>
        </section>

        {!where || asking ? (
          <WhereCard last={lastPoint(myId)} onWhere={useWhere} onCancel={where ? () => setAsking(false) : undefined} />
        ) : (
          <section className="panel px-4 py-3" aria-labelledby="far-title">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h2 id="far-title" className="min-w-0 truncate font-display text-[1.0625rem] font-bold text-ink">
                ไกลแค่ไหน จาก {where.label || 'จุดที่เลือก'}
              </h2>
              <button type="button" className="shrink-0 text-[0.9375rem] font-semibold underline underline-offset-4" onClick={() => setAsking(true)}>
                เปลี่ยนที่
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1 rounded-xl bg-table p-1">
              {DISTANCES.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={distance === d}
                  className={`h-11 rounded-lg font-semibold ${distance === d ? 'bg-ink text-white' : 'text-ink-soft hover:text-ink'}`}
                  onClick={() => {
                    setDistance(d);
                    keep('lunch:distance', d);
                  }}
                >
                  {distanceText(d)}
                </button>
              ))}
            </div>
            <label className="mt-1.5 flex min-h-12 cursor-pointer items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="block font-medium">ไม่ซ้ำร้านที่ไปใน 7 วันนี้</span>
                {skipRecent && skipped.length > 0 ? (
                  <span className="block text-sm text-ink-soft wrap-anywhere">
                    ข้าม {skipped.length} ร้าน: {skipped.map((shop) => shop.name).join(', ')}
                  </span>
                ) : null}
              </span>
              <input type="checkbox" className="h-5.5 w-5.5 shrink-0 accent-[#16233b]" checked={skipRecent} onChange={(e) => setSkipRecent(e.target.checked)} />
            </label>
          </section>
        )}

        <section className="panel px-4 pb-1 pt-3" aria-labelledby="pool-title">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="pool-title" className="font-display text-[1.0625rem] font-bold text-ink">
              สุ่มจาก {pool.length} ร้าน
            </h2>
            <button type="button" className="text-[0.9375rem] font-semibold underline underline-offset-4" onClick={() => setSheet('places')}>
              ร้านของเรา
            </button>
          </div>
          {mapState === 'loading' ? (
            <div className="py-4 text-center">
              <Spinner label="กำลังหาร้านใกล้ตัว" />
            </div>
          ) : mapState !== 'idle' && mapState !== 'ok' ? (
            <p className="py-2 text-sm font-semibold text-owe" role="alert">
              {mapState}{' '}
              <button type="button" className="inline-flex min-h-11 items-center underline underline-offset-4" onClick={() => setMapTry((n) => n + 1)}>
                ลองอีกครั้ง
              </button>
            </p>
          ) : null}
          {pool.length === 0 && mapState !== 'loading' ? (
            <p className="py-3 text-ink-soft">
              {where ? 'ไม่มีร้านในระยะนี้ ลองขยายระยะ ปิด "ไม่ซ้ำร้าน" หรือเพิ่มร้านของเรา' : 'เลือกที่ก่อน หรือเพิ่มร้านของเราเพื่อสุ่มจากร้านที่รู้จัก'}
            </p>
          ) : (
            <ul className="divide-y divide-line-soft">
              {pool.slice(0, SHOWN).map((shop) => (
                <li key={shop.key} className="flex min-h-14 items-center justify-between gap-3 py-1.5">
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-ink">{shop.name}</span>
                    <span className="block truncate text-sm text-ink-soft">
                      {[shop.own ? 'ร้านของเรา' : shop.kind, view.stats[shop.key] ? statsText(view.stats[shop.key]) : ''].filter(Boolean).join(' · ') || 'ยังไม่เคยไป'}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {shop.distanceM === undefined ? null : <span className="text-[0.9375rem] text-ink-soft">{distanceText(shop.distanceM)}</span>}
                    <button type="button" className="btn btn-ghost btn-sm" aria-label={`ไม่เอา ${shop.name} รอบนี้`} onClick={() => setRemoved((keys) => [...keys, shop.key])}>
                      ไม่เอา
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {pool.length > SHOWN || removed.length > 0 ? (
            <p className="py-2 text-sm text-ink-soft">
              {pool.length > SHOWN ? `และอีก ${pool.length - SHOWN} ร้าน ` : ''}
              {removed.length > 0 ? (
                <button type="button" className="font-semibold underline underline-offset-4" onClick={() => setRemoved([])}>
                  เอา {removed.length} ร้านที่ตัดออกกลับมา
                </button>
              ) : null}
            </p>
          ) : null}
        </section>

        <button type="button" className="btn btn-primary btn-block text-lg" disabled={pool.length === 0} onClick={spin}>
          สุ่มร้าน
        </button>
        {people.length > 0 && pool.length >= 2 ? (
          <div>
            <button type="button" className="btn btn-quiet btn-block" disabled={saving} onClick={() => void invite()}>
              ชวนเพื่อนตัดร้านก่อนสุ่ม
            </button>
            <p className="mt-1.5 text-center text-[0.8125rem] text-ink-soft">
              สุ่มมา {Math.min(8, pool.length)} ร้านให้ทุกคนตัดคนละ 1 ร้าน รายชื่อร้านของรอบจะเก็บไว้ที่เซิร์ฟเวอร์ 24 ชั่วโมงเพื่อให้เพื่อนเห็น
            </p>
          </div>
        ) : null}
        <p className="text-center text-[0.8125rem] text-ink-soft">
          ร้านใกล้ตัวจาก ©{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">
            ผู้ร่วมทำแผนที่ OpenStreetMap
          </a>
        </p>
      </div>

      <Sheet open={sheet === 'people'} onClose={() => setSheet(null)} title="ไปกับใคร">
        <p className="text-sm text-ink-soft">คนที่เลือกจะอยู่ในบิลร่างของร้านที่สุ่มได้ แก้ทีหลังได้</p>
        <FriendPicker
          picked={people.map((p) => p._id)}
          onChange={(_ids, friends) => {
            chose.current = true;
            setPeople(friends);
            keep(`lunch:people:${myId}`, friends);
          }}
        />
      </Sheet>
      <OwnPlacesSheet open={sheet === 'places'} onClose={() => setSheet(null)} places={view.places} stats={view.stats} onChanged={load} />
    </main>
  );
}
