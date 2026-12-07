'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { Avatar, Spinner } from '@/components/ui/Bits';
import { BillStamp, ShareStamp } from '@/components/ui/Receipt';
import { Sheet } from '@/components/ui/Sheet';
import { useFeedback } from '@/components/ui/Feedback';
import ActivityList, { type ActivityRow } from '@/components/admin/ActivityList';
import { api, errorText } from '@/lib/client/api';
import { formatThaiDate, formatThaiDateTime } from '@/lib/dates';
import { formatAmount } from '@/lib/money';

type Detail = {
  user: {
    id: string;
    name: string;
    email: string;
    role: 'admin' | 'user';
    bank: string;
    bankAccount: string;
    promptPay: string;
    createdAt: string | null;
    suspendedAt: string | null;
    sessionsRevokedAt: string | null;
    passwordChangedAt: string | null;
    lineLinkedAt: string | null;
    lastLoginAt: string | null;
    isSelf: boolean;
  };
  ownedBills: Array<{ id: string; title: string; total: number; status: string; stage: string; createdAt: string }>;
  joinedBills: Array<{ id: string; title: string; share: number; paid: boolean; createdAt: string }>;
  activity: ActivityRow[];
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="min-w-0 text-right text-ink wrap-anywhere">{children}</dd>
    </div>
  );
}

export default function AdminUserPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = use(params);
  const { toast, confirm } = useFeedback();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await api<Detail>(`/api/admin/users/${userId}`));
      setError('');
    } catch (e) {
      setError(errorText(e));
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      await api(`/api/admin/users/${userId}`, { method: 'PATCH', json: body });
      toast.ok(done);
      await load();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="note note-error">{error}</p>;
  if (!data) {
    return (
      <div className="py-12 text-center">
        <Spinner />
      </div>
    );
  }

  const u = data.user;
  const suspended = !!u.suspendedAt;

  return (
    <div className="space-y-5">
      <Link href="/admin/users" className="touch-target text-sm font-semibold text-ink-soft underline underline-offset-4">
        ผู้ใช้ทั้งหมด
      </Link>

      <div className="flex flex-wrap items-center gap-4">
        <Avatar name={u.name} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold text-ink wrap-anywhere sm:truncate">{u.name}</h1>
          <p className="text-ink-soft wrap-anywhere sm:truncate">{u.email}</p>
        </div>
        <div className="flex gap-2">
          {u.role === 'admin' ? <span className="rounded bg-ink px-2 py-1 text-sm font-semibold text-white">ผู้ดูแลระบบ</span> : null}
          {suspended ? <span className="rounded bg-owe-wash px-2 py-1 text-sm font-semibold text-owe">ถูกระงับ</span> : null}
        </div>
      </div>

      {suspended ? (
        <p className="note note-error">
          ระงับเมื่อ {formatThaiDateTime(u.suspendedAt)} บัญชีนี้เข้าสู่ระบบไม่ได้ และถูกออกจากระบบทุกที่แล้ว
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <div className="space-y-5">
          <section className="panel px-4 py-3" aria-labelledby="facts-title">
            <h2 id="facts-title" className="font-bold text-ink">
              ข้อมูลบัญชี
            </h2>
            <dl className="mt-1 divide-y divide-line-soft text-[0.9375rem]">
              <Fact label="สมัครเมื่อ">{formatThaiDate(u.createdAt)}</Fact>
              <Fact label="เข้าสู่ระบบล่าสุด">{u.lastLoginAt ? formatThaiDateTime(u.lastLoginAt) : '—'}</Fact>
              <Fact label="ธนาคาร">{u.bank || '—'} {u.bankAccount}</Fact>
              <Fact label="พร้อมเพย์">{u.promptPay || '—'}</Fact>
              <Fact label="LINE">{u.lineLinkedAt ? `เชื่อมแล้ว (${formatThaiDate(u.lineLinkedAt)})` : 'ยังไม่เชื่อม'}</Fact>
              <Fact label="เปลี่ยนรหัสผ่านล่าสุด">{u.passwordChangedAt ? formatThaiDateTime(u.passwordChangedAt) : '—'}</Fact>
            </dl>
          </section>

          <section className="panel p-4" aria-labelledby="actions-title">
            <h2 id="actions-title" className="font-bold text-ink">
              จัดการบัญชี
            </h2>
            {u.isSelf ? (
              <p className="mt-2 text-ink-soft">นี่คือบัญชีของคุณ จัดการสิทธิ์หรือระงับบัญชีตัวเองไม่ได้ จัดการบัญชีของคุณได้ที่<Link href="/admin/account" className="font-semibold text-ink underline underline-offset-4">หน้าบัญชีของฉัน</Link></p>
            ) : (
              <div className="mt-3 flex flex-col gap-2">
                <button
                  type="button"
                  className="btn btn-quiet justify-start"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: 'ส่งลิงก์ตั้งรหัสผ่านใหม่?',
                        body: `ระบบจะส่งอีเมลไปที่ ${u.email} ลิงก์ใช้ได้ 30 นาที`,
                        confirmText: 'ส่งลิงก์',
                      })
                    )
                      await act({ action: 'send-reset-link' }, `ส่งลิงก์ไปที่ ${u.email} แล้ว`);
                  }}
                >
                  ส่งลิงก์ตั้งรหัสผ่านใหม่
                </button>
                <button
                  type="button"
                  className="btn btn-quiet justify-start"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: `ให้ ${u.name} ออกจากระบบทุกที่?`,
                        body: 'ทุกอุปกรณ์ที่เข้าสู่ระบบไว้จะต้องเข้าสู่ระบบใหม่ บัญชียังใช้งานได้ตามปกติ',
                        confirmText: 'ออกจากระบบทุกที่',
                      })
                    )
                      await act({ action: 'revoke-sessions' }, `${u.name} ถูกออกจากระบบทุกที่แล้ว`);
                  }}
                >
                  ให้ออกจากระบบทุกที่
                </button>
                <button
                  type="button"
                  className="btn btn-quiet justify-start"
                  disabled={busy}
                  onClick={async () => {
                    const toAdmin = u.role !== 'admin';
                    if (
                      await confirm({
                        title: toAdmin ? `ตั้ง ${u.name} เป็นผู้ดูแลระบบ?` : `ถอด ${u.name} จากผู้ดูแลระบบ?`,
                        body: toAdmin
                          ? 'ผู้ดูแลระบบเห็นบัญชีและบิลของทุกคน แก้และลบบิลได้ และระงับบัญชีผู้อื่นได้'
                          : 'จะกลับเป็นผู้ใช้ทั่วไปทันที',
                        confirmText: toAdmin ? 'ตั้งเป็นผู้ดูแล' : 'ถอดสิทธิ์',
                        danger: !toAdmin,
                      })
                    )
                      await act({ action: 'set-role', role: toAdmin ? 'admin' : 'user' }, 'เปลี่ยนสิทธิ์แล้ว');
                  }}
                >
                  {u.role === 'admin' ? 'ถอดจากผู้ดูแลระบบ' : 'ตั้งเป็นผู้ดูแลระบบ'}
                </button>
                {suspended ? (
                  <button
                    type="button"
                    className="btn btn-primary justify-start"
                    disabled={busy}
                    onClick={() => void act({ action: 'restore' }, `คืนสิทธิ์ ${u.name} แล้ว`)}
                  >
                    คืนสิทธิ์การใช้งาน
                  </button>
                ) : (
                  <button type="button" className="btn btn-danger justify-start" disabled={busy} onClick={() => setSuspendOpen(true)}>
                    ระงับบัญชี
                  </button>
                )}
              </div>
            )}
          </section>
        </div>

        <div className="space-y-5">
          <section className="panel px-4 py-3" aria-labelledby="owned-title">
            <h2 id="owned-title" className="font-bold text-ink">
              บิลที่สร้าง ({data.ownedBills.length})
            </h2>
            {data.ownedBills.length === 0 ? (
              <p className="py-3 text-ink-soft">ยังไม่มี</p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {data.ownedBills.map((b) => (
                  <li key={b.id}>
                    <Link href={`/admin/bills/${b.id}`} className="flex items-center gap-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-ink">{b.title}</span>
                        <span className="text-sm text-ink-soft">{formatThaiDate(b.createdAt)}</span>
                      </span>
                      <span className="amount font-semibold">{formatAmount(b.total)}</span>
                      <BillStamp status={b.status} stage={b.stage} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel px-4 py-3" aria-labelledby="joined-title">
            <h2 id="joined-title" className="font-bold text-ink">
              ร่วมจ่ายในบิลของคนอื่น ({data.joinedBills.length})
            </h2>
            {data.joinedBills.length === 0 ? (
              <p className="py-3 text-ink-soft">ยังไม่มี</p>
            ) : (
              <ul className="divide-y divide-line-soft">
                {data.joinedBills.map((b) => (
                  <li key={b.id}>
                    <Link href={`/admin/bills/${b.id}`} className="flex items-center gap-3 py-2.5">
                      <span className="min-w-0 flex-1 truncate font-medium text-ink">{b.title}</span>
                      <span className="amount font-semibold">{formatAmount(b.share)}</span>
                      <ShareStamp paid={b.paid} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel px-4 py-3" aria-labelledby="activity-title">
            <div className="flex items-baseline justify-between">
              <h2 id="activity-title" className="font-bold text-ink">
                ประวัติการใช้งาน
              </h2>
              <Link
                href={`/admin/activity?actor=${u.id}`}
                className="touch-target text-sm font-semibold text-ink-soft underline underline-offset-4"
              >
                ดูทั้งหมด
              </Link>
            </div>
            <ActivityList rows={data.activity} />
          </section>
        </div>
      </div>

      <Sheet
        open={suspendOpen}
        onClose={() => setSuspendOpen(false)}
        title={`ระงับบัญชี ${u.name}?`}
        size="sm"
        footer={
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className="btn btn-quiet" onClick={() => setSuspendOpen(false)}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={async () => {
                setSuspendOpen(false);
                await act({ action: 'suspend', reason }, `ระงับบัญชี ${u.name} แล้ว`);
                setReason('');
              }}
            >
              ระงับบัญชี
            </button>
          </div>
        }
      >
        <p className="text-ink-soft">
          เข้าสู่ระบบไม่ได้ และถูกออกจากระบบทุกที่ทันที บิลและยอดที่ค้างกับคนอื่นยังอยู่ คืนสิทธิ์ได้ภายหลัง
        </p>
        <label className="label mt-4" htmlFor="suspend-reason">
          เหตุผล (บันทึกในประวัติ)
        </label>
        <textarea
          id="suspend-reason"
          className="field"
          rows={3}
          maxLength={200}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Sheet>
    </div>
  );
}
