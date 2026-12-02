'use client';

import Link from 'next/link';
import { AUDIT_ATTENTION, auditActionLabel } from '@/lib/auditLabels';
import { formatThaiDateTime, timeAgo } from '@/lib/dates';
import { formatAmount } from '@/lib/money';

export type ActivityRow = {
  id: string;
  action: string;
  actorId: string;
  actorEmail: string | null;
  targetType: string;
  targetId: string | null;
  ip?: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
};

function actorText(row: ActivityRow): string {
  if (row.actorId === 'system') return 'ระบบ';
  if (row.actorId.startsWith('guest:')) return 'Guest';
  return row.actorEmail || 'ผู้ใช้';
}

const roleText = (role: string) => (role === 'admin' ? 'ผู้ดูแลระบบ' : role === 'user' ? 'ผู้ใช้ทั่วไป' : role);

/** One line of detail from what the row recorded, in plain words. */
function detailText(row: ActivityRow): string {
  const m = row.meta ?? {};
  const parts: string[] = [];
  if (typeof m.title === 'string' && m.title) parts.push(`"${m.title}"`);
  if (typeof m.name === 'string' && m.name) parts.push(m.name);
  if (typeof m.participant === 'string' && m.participant) parts.push(m.participant);
  if (typeof m.email === 'string' && m.email && row.actorId === 'system') parts.push(m.email);
  if (typeof m.total === 'number') parts.push(`${formatAmount(m.total)} บาท`);
  if (typeof m.amount === 'number') parts.push(`${formatAmount(m.amount)} บาท`);
  if (typeof m.reason === 'string' && m.reason) {
    const reasons: Record<string, string> = {
      'wrong password': 'รหัสผ่านผิด',
      'no account': 'ไม่มีบัญชีนี้',
      suspended: 'บัญชีถูกระงับ',
    };
    parts.push(reasons[m.reason] ?? m.reason);
  }
  if (typeof m.from === 'string' && typeof m.to === 'string') parts.push(`${roleText(m.from)} → ${roleText(m.to)}`);
  if (row.action === 'SLIP_REJECTED') {
    if (m.receiverMatched === false) parts.push('บัญชีผู้รับไม่ตรง');
    else if (m.amountMatched === false) parts.push('ยอดไม่พอ');
    else if (m.tooOld === true) parts.push('สลิปเก่ากว่าบิล');
  }
  if (Array.isArray(m.fields) && m.fields.length) parts.push(`แก้: ${m.fields.join(', ')}`);
  if (typeof m.rows === 'number') parts.push(`${m.rows} แถว`);
  return parts.join(' · ');
}

function targetHref(row: ActivityRow): string | null {
  if (!row.targetId) return null;
  if (row.targetType === 'bill') return `/admin/bills/${row.targetId}`;
  if (row.targetType === 'user') return `/admin/users/${row.targetId}`;
  return null;
}

export default function ActivityList({ rows, compact = false }: { rows: ActivityRow[]; compact?: boolean }) {
  if (rows.length === 0) return <p className="py-6 text-center text-ink-soft">ยังไม่มีบันทึก</p>;
  return (
    <ul className="divide-y divide-line-soft">
      {rows.map((row) => {
        const attention = AUDIT_ATTENTION.has(row.action);
        const href = targetHref(row);
        const detail = detailText(row);
        const actorHref =
          row.actorId !== 'system' && !row.actorId.startsWith('guest:') ? `/admin/users/${row.actorId}` : null;
        return (
          <li key={row.id} className="flex gap-3 py-2.5">
            <span
              className={`mt-2 h-2 w-2 shrink-0 rounded-full ${attention ? 'bg-owe' : 'bg-line'}`}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="break-words text-ink">
                <span className={`font-semibold ${attention ? 'text-owe' : ''}`}>{auditActionLabel(row.action)}</span>
                {detail ? <span className="text-ink-soft"> · {detail}</span> : null}
              </p>
              <p className="truncate text-sm text-ink-soft">
                {actorHref ? (
                  <Link href={actorHref} className="underline-offset-2 hover:underline">
                    {actorText(row)}
                  </Link>
                ) : (
                  actorText(row)
                )}
                {href ? (
                  <>
                    {' · '}
                    <Link href={href} className="underline underline-offset-2">
                      ดู{row.targetType === 'bill' ? 'บิล' : 'บัญชี'}
                    </Link>
                  </>
                ) : null}
                {!compact && row.ip ? ` · ${row.ip}` : null}
              </p>
            </div>
            <time
              dateTime={row.createdAt}
              title={formatThaiDateTime(row.createdAt)}
              className="shrink-0 text-right text-sm text-ink-faint"
            >
              {compact ? timeAgo(row.createdAt) : formatThaiDateTime(row.createdAt)}
            </time>
          </li>
        );
      })}
    </ul>
  );
}
