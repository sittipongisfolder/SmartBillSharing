'use client';

import { useEffect, useRef, type ComponentType, type ReactNode, type SVGProps } from 'react';
import {
  CheckCircleIcon,
  ClockIcon,
  ExclamationTriangleIcon,
  MinusCircleIcon,
  QuestionMarkCircleIcon,
  WrenchScrewdriverIcon,
  XCircleIcon,
} from '@heroicons/react/24/solid';
import { Spinner } from '@/components/ui/Bits';
import { bangkokDayKey, formatThaiDateTime } from '@/lib/dates';
import type { CronHealth, HealthAnswer, ServiceState, ServiceStatus } from '@/lib/serviceHealth';
import type { QuotaCheck, QuotaFailureCode } from '@/lib/serviceQuota';
import type { FailureCode } from '@/models/serviceHealth';

// The admin overview's part about the outside services and the daily cron (#36,
// spec #12): a banner while something is failing or late, and a card for each,
// with the quota left and the button that reads it (#37).

const PANEL_ID = 'service-health';
const CRON_NAME = 'งานสรุปยอดค้างรายวัน';

/** `site`: where the quota and the provider's notices are; `keySite`: where its key is issued. */
const SERVICES: Record<ServiceStatus['key'], { name: string; does: string; site: string; keySite: string }> = {
  slipok: { name: 'SlipOK', does: 'ตรวจสลิปโอนเงิน', site: 'เว็บ SlipOK', keySite: 'เว็บ SlipOK' },
  typhoon: { name: 'Typhoon OCR', does: 'อ่านใบเสร็จจากรูป', site: 'เว็บ Typhoon', keySite: 'เว็บ Typhoon' },
  line: {
    name: 'LINE',
    does: 'ส่งข้อความแจ้งเตือน',
    site: 'เว็บ LINE Official Account Manager',
    keySite: 'เว็บ LINE Developers Console (developers.line.biz) แท็บ Messaging API ของ channel',
  },
  cloudinary: { name: 'Cloudinary', does: 'เก็บรูปสลิปและใบเสร็จ', site: 'เว็บ Cloudinary', keySite: 'เว็บ Cloudinary' },
};

type Icon = ComponentType<SVGProps<SVGSVGElement>>;
const STATES: Record<ServiceState, { text: string; tone: string; Icon: Icon }> = {
  ok: { text: 'ปกติ', tone: 'text-paid', Icon: CheckCircleIcon },
  failing: { text: 'ใช้งานไม่ได้', tone: 'text-owe', Icon: XCircleIcon },
  late: { text: 'ช้ากว่ากำหนด', tone: 'text-owe', Icon: ClockIcon },
  with_errors: { text: 'มีบางรายผิดพลาด', tone: 'text-saffron-deep', Icon: ExclamationTriangleIcon },
  unknown: { text: 'ไม่ทราบผล', tone: 'text-ink-soft', Icon: QuestionMarkCircleIcon },
  never_called: { text: 'ยังไม่มีการเรียก', tone: 'text-ink-soft', Icon: MinusCircleIcon },
  not_configured: { text: 'ยังไม่ตั้งค่า', tone: 'text-saffron-deep', Icon: WrenchScrewdriverIcon },
};

const LOOK_AT_LOGS = 'ให้ดู Logs ที่ Vercel';

const REASONS: Record<FailureCode, string> = {
  limit_reached: 'ใช้ครบโควตา เรียกถี่เกินไป หรือแพ็กเกจหมดอายุ',
  key_rejected: 'ผู้ให้บริการไม่ยอมรับคีย์ของเรา',
  timeout: 'ผู้ให้บริการตอบช้าเกินเวลาที่รอได้',
  unreachable: 'ติดต่อผู้ให้บริการไม่ได้',
  provider_error: 'ระบบของผู้ให้บริการขัดข้อง',
  not_configured: 'ตอนนั้นยังไม่ได้ตั้งค่า',
  crashed: 'หยุดกลางคัน',
};

const QUOTA_REASONS: Record<Exclude<QuotaFailureCode, 'not_configured'>, string> = {
  ...REASONS,
  unreadable: 'อ่านตัวเลขจากคำตอบของผู้ให้บริการไม่ได้',
};

const WHERE_KEYS_ARE = 'Vercel เมนู Settings > Environment Variables แล้วกด Redeploy (ชื่อตัวแปรดูได้ในไฟล์ .env.example)';

/** What an Admin can do about a failure, or where to look. */
function stepFor(code: FailureCode | null, { site, keySite }: { site: string; keySite: string }): string {
  switch (code) {
    case 'limit_reached':
      return `ดูโควตาและวันหมดอายุของแพ็กเกจที่${site} แล้วเติมหรือต่ออายุ ถ้ายังไม่หมด ให้รอสักครู่`;
    case 'key_rejected':
      return `คีย์อาจหมดอายุหรือถูกเปลี่ยน ให้ดูหรือสร้างคีย์ใหม่ที่${keySite} แล้วใส่ที่ ${WHERE_KEYS_ARE}`;
    case 'timeout':
      return `รอสักครู่แล้วดูอีกครั้ง ถ้ายังเป็นอยู่ ให้ดูประกาศที่${site}`;
    case 'unreachable':
      return `ให้ดูว่า${site} เปิดได้หรือไม่ ถ้าเปิดได้แต่ยังเป็นอยู่ ให้ดู Logs ที่ Vercel`;
    case 'provider_error':
      return `ต้องรอผู้ให้บริการแก้ไข ดูประกาศหรือแจ้งปัญหาได้ที่${site}`;
    // No code, or one that this version does not know: blame nobody.
    default:
      return LOOK_AT_LOGS;
  }
}

function resultText({ lastRunResult, lastRunCounts }: CronHealth): string {
  switch (lastRunResult) {
    case 'ok':
      return 'สำเร็จ';
    case 'with_errors':
      return lastRunCounts?.processed === 0 ? 'เสร็จ แต่ส่งไม่สำเร็จเลยสักราย' : 'เสร็จ แต่มีบางรายผิดพลาด';
    case 'crashed':
      return REASONS.crashed;
    default:
      return STATES.unknown.text;
  }
}

/** A moment in Bangkok time that never breaks in the middle. */
function Moment({ at }: { at: string | null }) {
  return at ? (
    <time dateTime={at} className="whitespace-nowrap">
      {formatThaiDateTime(at)}
    </time>
  ) : (
    <span>-</span>
  );
}

/** Shown only while a service is failing, or the daily cron crashed or is late. */
export function ServiceHealthBanner({ health }: { health: HealthAnswer | null }) {
  if (!health) return null;
  const { cron } = health;
  const problems = health.services
    .filter((s) => s.state === 'failing')
    .map((s) => ({ name: SERVICES[s.key].name, state: STATES.failing.text, when: 'ล้มเหลวล่าสุด', at: s.lastFailureAt }));
  if (cron.late || cron.state === 'failing') {
    const state = STATES[cron.late ? 'late' : 'failing'].text;
    problems.push({ name: CRON_NAME, state, when: 'รันล่าสุด', at: cron.lastRunAt });
  }
  if (problems.length === 0) return null;

  return (
    <section className="note note-error" aria-labelledby="service-banner-title">
      <h2 id="service-banner-title" className="flex items-center gap-2 font-bold">
        <ExclamationTriangleIcon className="h-5 w-5 shrink-0" aria-hidden="true" />
        มีบริการที่มีปัญหา
      </h2>
      <ul className="mt-1 space-y-1">
        {problems.map((p) => (
          <li key={p.name}>
            <span className="font-semibold">{p.name}</span> {p.state} ({p.when} <Moment at={p.at} />)
          </li>
        ))}
      </ul>
      <a href={`#${PANEL_ID}`} className="touch-target mt-1 font-semibold underline underline-offset-4">
        ดูสาเหตุและวิธีแก้
      </a>
    </section>
  );
}

function StateBadge({ state }: { state: ServiceState }) {
  const { text, tone, Icon } = STATES[state];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 font-semibold ${tone}`}>
      <Icon className="h-5 w-5" aria-hidden="true" />
      {text}
    </span>
  );
}

function Card({ name, does, state, children }: { name: string; does: string; state: ServiceState; children: ReactNode }) {
  return (
    <li className="panel p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <h3 className="font-bold text-ink">{name}</h3>
          <p className="text-sm text-ink-soft">{does}</p>
        </div>
        <StateBadge state={state} />
      </div>
      {children}
    </li>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-24 shrink-0 text-ink-soft">{label}</dt>
      <dd className="min-w-0 flex-1 text-ink">{children}</dd>
    </div>
  );
}

function Step({ children }: { children: ReactNode }) {
  return (
    <p className="mt-3 break-words border-t border-line-soft pt-3 text-sm text-ink">
      <span className="font-semibold">ต้องทำอะไร</span> {children}
    </p>
  );
}

/** The last press of the button: running, refused or lost, or what each provider's check gave. */
export type QuotaView = { busy: boolean; error: string; checks: QuotaCheck[] | null };

/** The page's answer with the figures of a check; a provider that failed keeps its old one. */
export function withQuotas(health: HealthAnswer, checks: QuotaCheck[]): HealthAnswer {
  const services = health.services.map((service) => {
    const check = checks.find((c) => c.key === service.key);
    return check?.ok ? { ...service, quota: check.quota, quotaCheckedAt: check.quotaCheckedAt } : service;
  });
  return { ...health, services };
}

const figure = (value: number) => value.toLocaleString('th-TH', { maximumFractionDigits: 2 });

/** What is left, then what the numbers count. The units are those of Quota in lib/serviceQuota.ts. */
function quotaLines({ key, quota, quotaCheckedAt }: ServiceStatus): string[] {
  const { used = 0, limit, remaining = 0, unit } = quota ?? {};
  const of = limit === undefined ? figure(used) : `${figure(used)} จาก ${figure(limit)}`;
  const left = limit === undefined ? '' : figure(Math.max(0, limit - used));
  switch (unit) {
    case 'messages': {
      const thisMonth = bangkokDayKey(quotaCheckedAt).slice(0, 7) === bangkokDayKey(new Date()).slice(0, 7);
      return [left ? `เหลือ ${left} ข้อความ` : 'ไม่จำกัดจำนวน', `ส่งแล้ว ${of} ข้อความ${thisMonth ? 'เดือนนี้' : 'ในเดือนที่ตรวจ'}`];
    }
    case 'slips':
      return [`เหลือ ${figure(remaining)} สลิป`, ...(used > 0 ? [`ใช้เกินแพ็กเกจไปแล้ว ${figure(used)} สลิป`] : [])];
    case 'credits':
      return left ? [`เหลือ ${left} เครดิต`, `ใช้ไป ${of} เครดิต`] : [`ใช้ไป ${of} เครดิต`, `${SERVICES[key].name} ไม่ได้แจ้งเพดาน`];
    default:
      return [];
  }
}

function QuotaFact({ service, check }: { service: ServiceStatus; check?: QuotaCheck }) {
  const { site } = SERVICES[service.key];
  // Typhoon has no endpoint that tells it.
  if (service.key === 'typhoon') return <Fact label="โควตา">ดูที่{site}</Fact>;
  const [first, ...rest] = quotaLines(service);
  return (
    <Fact label="โควตา">
      {first ? (
        <>
          <span className="block font-semibold">{first}</span>
          {rest.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
          <span className="block text-ink-soft">
            ตรวจเมื่อ <Moment at={service.quotaCheckedAt} />
          </span>
        </>
      ) : (
        <span className="block">ยังไม่เคยตรวจ</span>
      )}
      {check && !check.ok ? (
        <span className="mt-1 block font-semibold text-owe">
          {check.failureCode === 'not_configured'
            ? 'ตรวจไม่ได้เพราะยังไม่ได้ตั้งค่าคีย์'
            : `ตรวจครั้งล่าสุดไม่สำเร็จ: ${QUOTA_REASONS[check.failureCode]}${check.failureStatus ? ` (${check.failureStatus})` : ''}`}
        </span>
      ) : null}
      {check && !check.ok && check.failureCode !== 'not_configured' ? <span className="block">ดูเองได้ที่{site}</span> : null}
    </Fact>
  );
}

/** Who gave a new figure and who did not, for the eye and for a screen reader. */
function QuotaResult({ checks }: { checks: QuotaCheck[] }) {
  const names = (ok: boolean) => checks.filter((c) => c.ok === ok).map((c) => SERVICES[c.key].name).join(', ');
  const [read, failed] = [names(true), names(false)];
  return (
    <>
      {read ? <span className="block">ได้ตัวเลขใหม่: {read}</span> : null}
      {failed ? <span className="block">ไม่ได้ตัวเลขใหม่: {failed} (ดูเหตุผลที่บริการนั้น)</span> : null}
    </>
  );
}

function ServiceCard({ service, check }: { service: ServiceStatus; check?: QuotaCheck }) {
  const { name, does, ...sites } = SERVICES[service.key];
  const { state, failureCode, failureStatus, lastSuccessAt, lastFailureAt } = service;
  // The key came after the last thing recorded: nothing has tried it yet.
  const keyIsNew = failureCode === 'not_configured' && state === 'never_called';
  return (
    <Card name={name} does={does} state={state}>
      <dl className="mt-3 space-y-1 text-sm">
        <Fact label="สำเร็จล่าสุด">
          <Moment at={lastSuccessAt} />
        </Fact>
        <Fact label="ล้มเหลวล่าสุด">
          <Moment at={lastFailureAt} />
          {lastFailureAt ? (
            <span className="block">
              {(failureCode && REASONS[failureCode]) ?? 'ไม่ทราบสาเหตุ'}
              {failureStatus ? ` (${failureStatus})` : ''}
            </span>
          ) : null}
          {keyIsNew ? <span className="block">ตอนนี้ตั้งค่าแล้ว จะรู้ผลเมื่อมีการใช้งานครั้งถัดไป</span> : null}
        </Fact>
        <QuotaFact service={service} check={check} />
      </dl>
      {state === 'failing' ? <Step>{stepFor(failureCode, sites)}</Step> : null}
      {state === 'not_configured' ? <Step>บริการนี้ยังใช้ไม่ได้เพราะไม่มีคีย์ ให้ใส่คีย์ที่ {WHERE_KEYS_ARE}</Step> : null}
    </Card>
  );
}

function CronCard({ cron }: { cron: CronHealth }) {
  const { state, late, lastRunAt, lastRunCounts: counts } = cron;
  return (
    <Card name={CRON_NAME} does="แจ้งยอดค้างให้ผู้ใช้ทุกวัน เวลา 16:00 น." state={state}>
      <dl className="mt-3 space-y-1 text-sm">
        <Fact label="รันล่าสุด">
          <Moment at={lastRunAt} />
          {late && state !== 'late' ? <span className="block font-semibold text-owe">{STATES.late.text}</span> : null}
        </Fact>
        <Fact label="ผล">
          {lastRunAt ? <span className="block">{resultText(cron)}</span> : '-'}
          {counts ? (
            <span className="block">
              ส่ง {counts.processed} ราย · ผิดพลาด {counts.failedUsers} ราย
              {counts.linePushFailed ? ` · ส่งทาง LINE ไม่ได้ ${counts.linePushFailed} ราย` : ''}
            </span>
          ) : null}
        </Fact>
      </dl>
      <CronStep cron={cron} />
    </Card>
  );
}

function CronStep({ cron: { state, late } }: { cron: CronHealth }) {
  if (state === 'not_configured') return <Step>งานนี้รันไม่ได้เพราะไม่มีรหัสลับ ให้ใส่รหัสลับที่ {WHERE_KEYS_ARE}</Step>;
  if (late) return <Step>ครบ 26 ชั่วโมงแล้วยังไม่มีการรันครั้งใหม่ ให้ดูที่ Vercel เมนู Settings &gt; Cron Jobs ว่างานยังเปิดอยู่ และดู Logs ว่ามีการเรียกหรือไม่</Step>;
  if (state === 'failing') return <Step>ผู้ใช้บางรายอาจไม่ได้รับสรุปของวันนั้น ให้ดูสาเหตุใน Logs ที่ Vercel ระบบจะรันอีกครั้งในรอบถัดไป</Step>;
  if (state === 'with_errors') return <Step>รายที่ผิดพลาดอาจไม่ได้รับสรุปของวันนั้น ให้ดูสาเหตุใน Logs ที่ Vercel ระบบจะลองใหม่ในรอบถัดไป</Step>;
  if (state === 'unknown') return <Step>{LOOK_AT_LOGS}</Step>;
  return null;
}

/** The section on the overview. A failed read shows here and leaves the rest of the page alone. */
export function ServiceHealthPanel({
  health,
  error,
  busy,
  onRetry,
  quota,
  onCheckQuota,
}: {
  health: HealthAnswer | null;
  error: string;
  /** Trying again: the error and its button stay until the answer. */
  busy: boolean;
  onRetry: () => void;
  quota: QuotaView;
  onCheckQuota: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const hadError = useRef(false);
  useEffect(() => {
    // The button went away with the error and took the focus with it. Someone
    // who moved on to another control in the meantime keeps their place.
    if (hadError.current && !error && document.activeElement === document.body) heading.current?.focus();
    hadError.current = error !== '';
  }, [error]);

  return (
    <section id={PANEL_ID} aria-labelledby="service-health-title" className="scroll-mt-20">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 ref={heading} tabIndex={-1} id="service-health-title" className="font-bold text-ink">
          บริการภายนอก
        </h2>
        {health && !error ? (
          <button type="button" className="btn btn-quiet" aria-disabled={quota.busy} onClick={quota.busy ? undefined : onCheckQuota}>
            {quota.busy ? 'กำลังตรวจโควตา' : 'ตรวจโควตาตอนนี้'}
          </button>
        ) : null}
      </div>
      <p className="mt-1 text-sm text-ink-soft">
        สถานะมาจากการใช้งานจริงครั้งล่าสุด เมื่อแก้ปัญหาแล้ว จะเปลี่ยนเป็นปกติหลังมีการใช้งานที่สำเร็จ
      </p>
      {/* There and empty from the first render, so a screen reader hears what comes into it. */}
      <div role="status" className="text-sm text-ink [&>*]:mt-2">
        {quota.busy ? <span className="sr-only">กำลังตรวจโควตา</span> : quota.checks && !quota.error ? <QuotaResult checks={quota.checks} /> : null}
      </div>
      {quota.error ? (
        <p role="alert" className="note note-error mt-2">
          {quota.error}
        </p>
      ) : null}
      <div className="mt-3">
        {error ? (
          <div className="note note-error" role="alert">
            <p>{error}</p>
            {/* aria-disabled, not disabled: a disabled button loses the focus. */}
            <button type="button" className="btn btn-quiet mt-2" aria-disabled={busy} onClick={busy ? undefined : onRetry}>
              {busy ? 'กำลังลองอีกครั้ง' : 'ลองอีกครั้ง'}
            </button>
          </div>
        ) : health ? (
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {health.services.map((service) => (
              <ServiceCard key={service.key} service={service} check={quota.checks?.find((c) => c.key === service.key)} />
            ))}
            <CronCard cron={health.cron} />
          </ul>
        ) : (
          <Spinner />
        )}
      </div>
    </section>
  );
}
