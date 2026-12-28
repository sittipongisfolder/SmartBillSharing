'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import ResultReceipt, { type TurnLine } from '@/components/lunch/ResultReceipt';
import { EmptyState, PageHeader, Spinner } from '@/components/ui/Bits';
import { useFeedback } from '@/components/ui/Feedback';
import { api, ApiError, errorText } from '@/lib/client/api';
import { mapLinkOf } from '@/lib/lunch/place';
import type { RoundView } from '@/lib/lunch/rounds';
import type { TurnView } from '@/lib/lunch/store';

/** How often the round is read again while the page is in front: other people strike meanwhile. */
const REFRESH_MS = 4000;

/** A shared round of "กินไหนดี": everyone strikes one shop, the maker spins from what is left. */
export default function LunchRoundPage() {
  const { roundId } = useParams<{ roundId: string }>();
  const router = useRouter();
  const { toast, confirm } = useFeedback();
  const [round, setRound] = useState<RoundView | null>(null);
  const [gone, setGone] = useState('');
  const [busy, setBusy] = useState(false);
  const [payer, setPayer] = useState<TurnLine | null>(null);

  // Each read and each change takes a number; an answer is shown only while its number is the newest.
  // A refresh sent before a spin and answered after it would else put the old shop back on the screen.
  const newest = useRef(0);
  const load = useCallback(async () => {
    const mine = (newest.current += 1);
    try {
      const { round: read } = await api<{ round: RoundView }>(`/api/lunch/rounds/${roundId}`);
      if (mine !== newest.current) return;
      setRound(read);
      setGone('');
    } catch (e) {
      // Gone is gone; a lost connection keeps what is on the screen and tries again.
      if (mine === newest.current && e instanceof ApiError && (e.status === 404 || e.status === 403)) setGone(errorText(e));
    }
  }, [roundId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, REFRESH_MS);
    const onBack = () => void load();
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [load]);

  // Whose turn it is to pay, for the people of the round: asked once the people are known.
  const meId = round?.meId ?? '';
  const others = (round?.people ?? []).filter((p) => p.userId !== meId).map((p) => p.userId).join(',');
  useEffect(() => {
    if (!others) return;
    let stale = false;
    api<{ turn: TurnView }>(`/api/lunch/turn?with=${others}`)
      .then(({ turn }) => {
        if (stale || !turn) return;
        const nameOf = (id: string) => (id === meId ? 'คุณ' : (turn.names[id] ?? 'เพื่อน'));
        setPayer({ names: turn.turn.map(nameOf), paid: turn.people.map((p) => ({ name: nameOf(p.userId), times: p.paid })) });
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [others, meId]);

  /** One change to the round, then the round as it is now. */
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    // A refresh still on its way read the round before this change.
    newest.current += 1;
    try {
      await run();
    } catch (e) {
      toast.error(errorText(e));
    }
    await load();
    setBusy(false);
  };

  if (gone) {
    return (
      <main className="mx-auto max-w-md px-4 pt-6">
        <EmptyState title="ไม่มีรอบนี้แล้ว" action={<Link href="/lunch" className="btn btn-primary">กลับไปกินไหนดี</Link>}>
          {gone}
        </EmptyState>
      </main>
    );
  }
  if (!round) {
    return (
      <main className="mx-auto max-w-md px-4 py-16 text-center">
        <Spinner label="กำลังโหลดรอบ" />
      </main>
    );
  }

  const nameOf = (id: string) => (id === meId ? 'คุณ' : (round.people.find((p) => p.userId === id)?.name ?? 'เพื่อน'));
  const left = round.shops.filter((shop) => shop.struckBy.length === 0);
  const spun = round.results.length > 0;
  const result = round.shops.find((shop) => shop.key === round.results.at(-1)) ?? null;
  const earlier = [...new Set(round.results.slice(0, -1))].filter((key) => key !== result?.key).reverse();
  const waiting = round.people.filter((p) => !round.shops.some((shop) => shop.struckBy.includes(p.userId)));

  const keep = async () => {
    if (!result) return;
    setBusy(true);
    try {
      const { key, name, lat, lon, mapUrl } = result;
      await api('/api/bills/draft', {
        method: 'POST',
        json: { splitType: 'equal', title: name, participants: round.people.filter((p) => p.userId !== meId).map((p) => ({ kind: 'user', userId: p.userId, name: p.name })), place: { key, name, lat, lon, mapUrl } },
      });
      toast.ok(`เก็บ ${name} เป็นบิลร่างแล้ว กินเสร็จถ่ายใบเสร็จได้จากหน้าหลัก`);
      router.push('/dashboard');
    } catch (e) {
      toast.error(errorText(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ title: 'ลบรอบนี้ใช่ไหม เพื่อนจะเปิดรอบนี้ไม่ได้อีก', confirmText: 'ลบรอบ', danger: true }))) return;
    setBusy(true);
    try {
      await api(`/api/lunch/rounds/${roundId}`, { method: 'DELETE' });
      router.push('/lunch');
    } catch (e) {
      toast.error(errorText(e));
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto max-w-md space-y-3 px-4 pt-3">
      <Link href="/lunch" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
        กลับไปกินไหนดี
      </Link>
      {result ? (
        <>
          <ResultReceipt key={round.results.length} shop={result} turn={round.results.length} people={round.people.map((p) => nameOf(p.userId))} payer={payer} />
          {round.mine ? (
            <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void keep()}>
              ไปร้านนี้ เก็บเป็นบิลร่าง
            </button>
          ) : (
            <p className="note text-center">{round.makerName} จะเก็บร้านนี้เป็นบิลร่าง แล้วคุณจะเห็นบิลเมื่อเปิดบิล</p>
          )}
          <div className={round.mine ? 'grid grid-cols-2 gap-2.5' : ''}>
            {round.mine ? (
              <button type="button" className="btn btn-quiet" disabled={busy || left.length < 2} onClick={() => void act(() => api(`/api/lunch/rounds/${roundId}/spin`, { method: 'POST' }))}>
                สุ่มใหม่
              </button>
            ) : null}
            <a href={mapLinkOf(result)} target="_blank" rel="noreferrer" className={`btn btn-quiet ${round.mine ? '' : 'btn-block'}`}>
              เปิด Google Maps
            </a>
          </div>
          {earlier.length > 0 ? (
            <p className="text-sm text-ink-soft wrap-anywhere">ออกไปแล้วรอบนี้: {earlier.map((key) => round.shops.find((shop) => shop.key === key)?.name).join(', ')}</p>
          ) : null}
        </>
      ) : (
        <PageHeader
          title={round.mine ? 'รอบของคุณ' : `รอบของ ${round.makerName}`}
          lead={`ตัดร้านที่ไม่อยากไปได้คนละ 1 ร้าน แล้ว${round.mine ? 'คุณ' : ` ${round.makerName} `}จะสุ่มจากร้านที่เหลือ`}
        />
      )}

      <section className="panel px-4 pb-1 pt-3" aria-labelledby="shops-title">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="shops-title" className="font-display text-[1.0625rem] font-bold text-ink">
            {spun ? `ร้านในรอบ ${round.shops.length} ร้าน` : `เหลือ ${left.length} จาก ${round.shops.length} ร้าน`}
          </h2>
          <span className="shrink-0 text-sm text-ink-soft">{round.people.length} คน</span>
        </div>
        <ul className="divide-y divide-line-soft">
          {round.shops.map((shop) => {
            const struck = shop.struckBy.length > 0;
            const mine = round.myStrike === shop.key;
            // The last shop left stays: somebody has to be gone to.
            const canStrike = !spun && !round.myStrike && (struck || left.length > 1);
            return (
              <li key={shop.key} className="flex min-h-14 items-center justify-between gap-3 py-1.5">
                <span className="min-w-0">
                  <span className={`block truncate font-semibold ${struck ? 'text-ink-soft line-through' : 'text-ink'}`}>{shop.name}</span>
                  <span className="block truncate text-sm text-ink-soft">
                    {struck
                      ? `${shop.struckBy.map(nameOf).join(', ')} ตัดออก`
                      : (shop.own ? 'ร้านของเรา' : shop.kind) || 'ยังอยู่ในรอบ'}
                  </span>
                </span>
                {mine && !spun ? (
                  <button type="button" className="btn btn-ghost btn-sm shrink-0" disabled={busy} aria-label={`เอา ${shop.name} กลับมา`} onClick={() => void act(() => api(`/api/lunch/rounds/${roundId}/strike`, { method: 'DELETE' }))}>
                    เอากลับ
                  </button>
                ) : canStrike ? (
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm shrink-0"
                    disabled={busy}
                    aria-label={`ตัด ${shop.name} ออก`}
                    onClick={() => void act(() => api(`/api/lunch/rounds/${roundId}/strike`, { method: 'POST', json: { key: shop.key } }))}
                  >
                    ตัดออก
                  </button>
                ) : result?.key === shop.key ? (
                  <span className="shrink-0 text-sm font-semibold text-paid">ได้ร้านนี้</span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      {!spun ? (
        <>
          <p className="text-sm text-ink-soft wrap-anywhere" role="status">
            {waiting.length === 0 ? 'ทุกคนตัดครบแล้ว' : `ยังไม่ได้ตัด: ${waiting.map((p) => nameOf(p.userId)).join(', ')}`}
          </p>
          {round.mine ? (
            <button type="button" className="btn btn-primary btn-block text-lg" disabled={busy} onClick={() => void act(() => api(`/api/lunch/rounds/${roundId}/spin`, { method: 'POST' }))}>
              สุ่มจากที่เหลือ {left.length} ร้าน
            </button>
          ) : (
            <p className="note text-center">รอ {round.makerName} กดสุ่ม หน้านี้จะแสดงผลเอง</p>
          )}
        </>
      ) : null}

      {round.mine ? (
        <div className="text-center">
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void remove()}>
            ลบรอบนี้
          </button>
        </div>
      ) : null}
      <p className="pb-2 text-center text-[0.8125rem] text-ink-soft">รอบนี้เก็บไว้ 24 ชั่วโมงแล้วลบเอง</p>
    </main>
  );
}
