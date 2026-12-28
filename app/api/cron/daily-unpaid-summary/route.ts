// app/api/cron/daily-unpaid-summary/route.ts
import { NextResponse } from 'next/server';
import { createHash, timingSafeEqual } from 'crypto';
import mongoose from 'mongoose';
import { connectMongoDB } from '@/lib/mongodb';
import Bill from '@/models/bill';
import Notification from '@/models/notification';
import NotificationSettings from '@/models/notificationSettings';
import { pushToUserLine } from '@/lib/lineNotify';
import { canReceiveNotices } from '@/lib/noticeRecipient';
import { amountDue } from '@/lib/billStatus';
import { addSatang, fromSatang, toSatang } from '@/lib/money';
import { openTransfersFrom } from '@/lib/trip/store';
import { recordCronRun } from '@/lib/serviceHealth';
import type { CronCounts } from '@/models/serviceHealth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Res = { ok: boolean; message: string; processed?: number };

const BANGKOK_TZ = 'Asia/Bangkok';
const BANGKOK_UTC_OFFSET_HOURS = 7;
const DAILY_SUMMARY_HOUR_TH = 16;

const dateKeyTH = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BANGKOK_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);

  const y = parts.find((p) => p.type === 'year')?.value ?? '0000';
  const m = parts.find((p) => p.type === 'month')?.value ?? '00';
  const day = parts.find((p) => p.type === 'day')?.value ?? '00';
  return `${y}-${m}-${day}`;
};

const bangkokDayUtcRange = (d: Date) => {
  const [y, m, day] = dateKeyTH(d).split('-').map((v) => Number(v));
  const startUtc = new Date(Date.UTC(y, m - 1, day, -BANGKOK_UTC_OFFSET_HOURS, 0, 0, 0));
  const endUtc = new Date(startUtc.getTime() + 24 * 60 * 60 * 1000);
  return { startUtc, endUtc };
};

const daysBetween = (from: Date, to: Date) =>
  Math.max(0, Math.floor((to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24)));

const formatTHB = (value: number) =>
  new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

function extractBearerToken(req: Request): string {
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.toLowerCase().startsWith('bearer ')) return '';
  return auth.slice(7).trim();
}

// Compares in constant time, so the response time does not reveal the secret.
function secretsMatch(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  // The secret comes in the Authorization header only (Vercel Cron sends it
  // there). A secret in the address would be written to every access log.
  const secret = extractBearerToken(req);
  const expected = process.env.CRON_SECRET ?? '';
  // Closed when the secret is not configured: an unset variable must not open the route.
  if (!expected || !secretsMatch(secret, expected)) {
    return NextResponse.json({ ok: false, message: 'Forbidden' } satisfies Res, { status: 403 });
  }

  const startedAt = new Date();
  const counts: CronCounts = { processed: 0, failedUsers: 0, linePushFailed: 0 };
  let answer: NextResponse;
  try {
    answer = await sendSummaries(counts);
  } catch (error) {
    await recordCronRun({ startedAt, counts, crashed: true });
    throw error;
  }
  await recordCronRun({ startedAt, counts });
  return answer;
}

/** Monday, in Bangkok. */
const LINE_WEEKDAY = 1;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** One run. Counts into `counts`, so a run that stops half way still says how far it came. */
async function sendSummaries(counts: CronCounts): Promise<NextResponse> {
  await connectMongoDB();

  const now = new Date();
  const today = dateKeyTH(now);
  const { startUtc: bangkokDayStartUtc, endUtc: bangkokDayEndUtc } = bangkokDayUtcRange(now);

  const settingsList = await NotificationSettings.find({})
    .select('userId dailySummaryEnabled lastDailySummaryAt')
    .lean();

  let scannedUsers = 0;
  let skippedDisabled = 0;
  let skippedAlreadySentToday = 0;
  let skippedNoUnpaid = 0;
  let skippedAdmin = 0;
  let skippedAlreadyHasNotification = 0;
  let lineDelivered = 0;
  let lineSkippedNotLinked = 0;
  // The app is told every day, LINE once a week: a message a day to each person
  // who owes was the largest user of the plan's 300 a month.
  const lineToday = new Date(now.getTime() + BANGKOK_OFFSET_MS).getUTCDay() === LINE_WEEKDAY;

  for (const s of settingsList) {
    scannedUsers += 1;

    // One user's failure must not stop everyone after them.
    try {

    if (s.dailySummaryEnabled === false) {
      skippedDisabled += 1;
      continue;
    }

    const lastKey = s.lastDailySummaryAt ? dateKeyTH(new Date(s.lastDailySummaryAt)) : '';
    if (lastKey === today) {
      skippedAlreadySentToday += 1;
      continue;
    }

    const userId = s.userId as mongoose.Types.ObjectId;

    // An Admin gets no summary. Nothing is marked or written for one.
    if (!(await canReceiveNotices(userId))) {
      skippedAdmin += 1;
      continue;
    }

    // bills ที่ user นี้ยัง unpaid
    // Published bills only: nobody owes anything on a draft yet.
    const bills = await Bill.find({
      stage: { $ne: 'draft' },
      // A trip's bill is paid with the trip.
      tripId: null,
      participants: { $elemMatch: { userId, paymentStatus: 'unpaid' } },
    })
      .select('title participants createdAt')
      .lean();

    let unpaidCount = 0;
    let owedSatang = 0;
    let maxOverdueDays = 0;

    for (const b of bills) {
      const participants = (b as unknown as { participants?: Array<{ userId?: unknown; paymentStatus?: string; amount?: number; paidAmount?: number }> }).participants ?? [];
      const me = participants.find((p) => String(p.userId ?? '') === String(userId) && p.paymentStatus === 'unpaid');
      if (!me) continue;

      unpaidCount += 1;
      // Someone who paid before their share was raised owes the rest, not the whole share.
      owedSatang = addSatang(owedSatang, toSatang(amountDue(me)));

      const createdAt = (b as unknown as { createdAt?: Date }).createdAt ?? now;
      const overdue = daysBetween(new Date(createdAt), now);
      if (overdue > maxOverdueDays) maxOverdueDays = overdue;
    }

    const transfers = await openTransfersFrom(String(userId));
    for (const transfer of transfers) {
      owedSatang = addSatang(owedSatang, toSatang(transfer.amount));
      maxOverdueDays = Math.max(maxOverdueDays, daysBetween(transfer.since, now));
    }
    const billCount = unpaidCount;
    unpaidCount += transfers.length;
    const what = [billCount > 0 ? `${billCount} บิล` : '', transfers.length > 0 ? `${transfers.length} ทริป` : ''].filter(Boolean).join(' และ ');

    const totalOwed = fromSatang(owedSatang);

    // Marked as done for today only once the work for this user is finished:
    // marking first would skip a user whose message failed to send.
    const markDone = () =>
      NotificationSettings.updateOne({ userId }, { $set: { lastDailySummaryAt: now } });

    if (unpaidCount === 0) {
      await markDone();
      skippedNoUnpaid += 1;
      continue;
    }

    // กันซ้ำ: วันนี้เคยส่งแล้วไหม
    const already = await Notification.findOne({
      userId,
      type: 'DAILY_UNPAID_SUMMARY',
      createdAt: { $gte: bangkokDayStartUtc, $lt: bangkokDayEndUtc },
    })
      .select('_id')
      .lean();
    if (already) {
      await markDone();
      skippedAlreadyHasNotification += 1;
      continue;
    }

    await Notification.create({
      userId,
      type: 'DAILY_UNPAID_SUMMARY',
      title: `สรุปยอดค้างวันนี้ (${what})`,
      message: `วันนี้คุณค้างจ่าย ${what} / ยอดรวม ${totalOwed.toFixed(
        2
      )} บาท (ค้างสูงสุด ${maxOverdueDays} วัน)`,
      meta: { unpaidCount, totalOwed, maxOverdueDays },
      isRead: false,
    });

    if (!lineToday) {
      await markDone();
      counts.processed += 1;
      continue;
    }

    const lineResult = await pushToUserLine(
      String(userId),
      [
        'สรุปยอดค้างประจำสัปดาห์',
        `คุณค้างจ่าย ${what}`,
        `ยอดรวม ${formatTHB(totalOwed)} บาท`,
        `ค้างสูงสุด ${maxOverdueDays} วัน`,
      ].join('\n')
    );

    if (lineResult.ok) {
      lineDelivered += 1;
    } else if (lineResult.reason === 'not_linked' || lineResult.reason === 'not_recipient') {
      lineSkippedNotLinked += 1;
    } else {
      counts.linePushFailed += 1;
    }

    await markDone();
    counts.processed += 1;
    } catch (error) {
      counts.failedUsers += 1;
      console.error('Daily summary failed for one user:', error);
    }
  }

  return NextResponse.json({
    ok: true,
    message: 'done',
    processed: counts.processed,
    scannedUsers,
    skippedDisabled,
    skippedAlreadySentToday,
    skippedNoUnpaid,
    skippedAdmin,
    skippedAlreadyHasNotification,
    lineDelivered,
    lineSkippedNotLinked,
    linePushFailed: counts.linePushFailed,
    failedUsers: counts.failedUsers,
    fixedDailySummaryHourTH: DAILY_SUMMARY_HOUR_TH,
  });
}
