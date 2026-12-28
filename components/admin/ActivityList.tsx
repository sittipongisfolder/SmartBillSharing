'use client';

import Link from 'next/link';
import { AUDIT_ATTENTION, auditActionLabel, auditReasonLabel } from '@/lib/auditLabels';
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
    parts.push(auditReasonLabel(m.reason));
  }
  if (typeof m.from === 'string' && typeof m.to === 'string') parts.push(`${roleText(m.from)} → ${roleText(m.to)}`);
  if (row.action === 'SLIP_REJECTED') {
    if (m.nameDiffers === true) parts.push('ชื่อบัญชีผู้รับไม่ตรง');
    else if (m.receiverMatched === false) parts.push('บัญชีผู้รับไม่ตรง');
    else if (m.amountMatched === false) parts.push('ยอดไม่พอ');
    else if (m.tooOld === true) parts.push('สลิปเก่ากว่าบิล');
  }
  if (Array.isArray(m.fields) && m.fields.length) parts.push(`แก้: ${m.fields.join(', ')}`);
  if (typeof m.people === 'number') parts.push(`${m.people} คน`);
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
              {/* A flex line, not a truncated paragraph: each link is its own touch target and a long
                  e-mail is cut inside its own box instead of widening the page. */}
              <p className="flex min-w-0 items-center text-sm text-ink-soft">
                {actorHref ? (
                  <Link href={actorHref} className="touch-target min-w-0 underline-offset-2 hover:underline">
                    <span className="truncate">{actorText(row)}</span>
                  </Link>
                ) : (
                  <span className="truncate">{actorText(row)}</span>
                )}
                {href ? (
                  <>
                    <span className="shrink-0 whitespace-pre" aria-hidden="true">{' · '}</span>
                    <Link href={href} className="touch-target shrink-0 underline underline-offset-2">
                      ดู{row.targetType === 'bill' ? 'บิล' : 'บัญชี'}
                    </Link>
                  </>
                ) : null}
                {/* The IP gives way first, so a narrow line still shows who acted. */}
                {!compact && row.ip ? (
                  <span className="min-w-0 shrink-[100] truncate whitespace-pre">{` · ${row.ip}`}</span>
                ) : null}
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
