'use client';

import { useCallback, useEffect, useState } from 'react';
import { BellAlertIcon } from '@heroicons/react/24/outline';
import { useFeedback } from '@/components/ui/Feedback';
import { api, errorText } from '@/lib/client/api';
import { notReadySummary, remindSummary, REMINDERS_PER_BILL, type RemindPerson, type RemindResult } from '@/lib/client/remind';

/**
 * Asks everyone who still owes on a bill (#147), or the sender of a trip's
 * Transfer: `path` is its remind route. `owing` changes when a
 * share or a payment does, and the list is read again.
 */
export default function RemindButton({ path, owing }: { path: string; owing: string }) {
  const { toast, confirm } = useFeedback();
  const [people, setPeople] = useState<RemindPerson[]>([]);
  const [results, setResults] = useState<RemindResult[] | null>(null);
  const [step, setStep] = useState<'idle' | 'asking' | 'sending'>('idle');

  const read = useCallback(async () => {
    const data = await api<{ people: RemindPerson[] }>(path);
    setPeople(data.people);
    return data.people;
  }, [path]);

  useEffect(() => {
    // Without the list there is no button; the rest of the bill does not need it.
    read().catch(() => setPeople([]));
  }, [read, owing]);

  const remind = async () => {
    setStep('asking');
    try {
      // Read again, so the names asked about are the people who are reminded.
      const ready = (await read()).filter((person) => person.state === 'ready');
      if (ready.length === 0) return;
      const yes = await confirm({
        title: `ทวง ${ready.length} คน?`,
        body: `จะส่งแจ้งเตือนถึง ${ready.map((person) => person.name).join(', ')} ในแอป และทาง LINE ถ้าเชื่อมไว้ พร้อมยอดที่ค้างและลิงก์จ่าย ส่งแล้วเรียกคืนไม่ได้ ทวงได้วันละครั้ง รวมไม่เกิน ${REMINDERS_PER_BILL} ครั้งต่อคน`,
        confirmText: 'ส่งเลย',
      });
      if (!yes) return;
      setStep('sending');
      const data = await api<{ results: RemindResult[] }>(path, { method: 'POST' });
      setResults(data.results);
      await read().catch(() => undefined);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setStep('idle');
    }
  };

  if (people.length === 0 && !results) return null;
  const canSend = people.some((person) => person.state === 'ready');
  const lines = results ? remindSummary(results) : notReadySummary(people);

  return (
    <div>
      {people.length > 0 ? (
        <button type="button" className="btn btn-primary" onClick={() => void remind()} disabled={!canSend || step !== 'idle'}>
          <BellAlertIcon className="h-5 w-5" aria-hidden="true" />
          {step === 'sending' ? 'กำลังทวง…' : canSend ? 'ทวงเลย' : people.some((person) => person.state === 'today') ? 'ทวงแล้ววันนี้' : people.some((person) => person.state === 'limit') ? 'ทวงครบแล้ว' : 'ทวงไม่ได้'}
        </button>
      ) : null}
      <div role="status" className="mt-2 space-y-0.5 text-sm text-ink-soft empty:hidden">
        {lines.map((line) => (
          <p key={line} className="wrap-anywhere">
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}
