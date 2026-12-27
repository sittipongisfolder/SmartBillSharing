import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceHealthBanner, ServiceHealthPanel, withQuotas, type QuotaView } from "@/components/admin/ServiceHealth";
import type { CronHealth, HealthAnswer, ServiceStatus } from "@/lib/serviceHealth";
import type { QuotaCheck, QuotaFailureCode } from "@/lib/serviceQuota";
import { FAILURE_CODES } from "@/models/serviceHealth";

const SUCCESS = "2026-12-05T14:40:00.000Z"; // 21:40 in Bangkok
const FAILURE = "2026-12-06T02:12:00.000Z"; // 09:12 in Bangkok
const RUN = "2026-12-06T09:00:00.000Z"; // 16:00 in Bangkok

const service = (key: ServiceStatus["key"], fields: Partial<ServiceStatus> = {}): ServiceStatus => ({
  key, state: "ok", lastSuccessAt: SUCCESS, lastFailureAt: null, failureCode: null, failureStatus: null, quota: null, quotaCheckedAt: null, ...fields,
});
const failing = (key: ServiceStatus["key"], fields: Partial<ServiceStatus> = {}) =>
  service(key, { state: "failing", lastFailureAt: FAILURE, failureCode: "limit_reached", failureStatus: 429, ...fields });
const cron = (fields: Partial<CronHealth> = {}): CronHealth => ({
  key: "daily-cron", state: "ok", late: false, lastRunAt: RUN, lastRunResult: "ok", lastRunCounts: { processed: 14, failedUsers: 0, linePushFailed: 0 }, ...fields,
});
const health = (services: ServiceStatus[] = [], run = cron()): HealthAnswer => ({ services, cron: run });

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const banner = (data: HealthAnswer | null) => renderToStaticMarkup(createElement(ServiceHealthBanner, { health: data }));
const IDLE: QuotaView = { busy: false, error: "", checks: null };
const panel = (data: HealthAnswer | null, error = "", busy = false, quota = IDLE) =>
  renderToStaticMarkup(createElement(ServiceHealthPanel, { health: data, error, busy, onRetry: () => {}, quota, onCheckQuota: () => {} }));

describe("the banner", () => {
  it.each<[string, HealthAnswer | null]>([
    ["nothing read yet", null],
    ["all well", health([service("slipok"), service("line")])],
    ["never called", health([service("slipok", { state: "never_called", lastSuccessAt: null })], cron({ state: "never_called", lastRunAt: null, lastRunResult: null, lastRunCounts: null }))],
    ["a key is missing", health([service("slipok", { state: "not_configured" })], cron({ state: "not_configured" }))],
    ["an old failure, well since", health([service("slipok", { lastFailureAt: FAILURE, failureCode: "timeout" })])],
    ["a run with errors", health([], cron({ state: "with_errors", lastRunResult: "with_errors", lastRunCounts: { processed: 3, failedUsers: 2, linePushFailed: 0 } }))],
    ["a run whose result is unknown", health([], cron({ state: "unknown", lastRunResult: null }))],
  ])("is not there: %s", (_name, data) => expect(banner(data)).toBe(""));

  it("names each failing service and when, under a heading", () => {
    const html = banner(health([failing("slipok"), service("typhoon"), failing("line", { failureCode: "timeout", failureStatus: null })]));
    expect(html).toMatch(/<h2[^>]*>.*มีบริการที่มีปัญหา.*<\/h2>/);
    expect(text(html)).toContain("SlipOK ใช้งานไม่ได้ (ล้มเหลวล่าสุด 6 ธ.ค. 2569 09:12 )");
    expect(text(html)).toContain("LINE ใช้งานไม่ได้");
    expect(text(html)).not.toContain("Typhoon");
  });

  it.each<[string, Partial<CronHealth>, string]>([
    ["late", { state: "late", late: true }, "ช้ากว่ากำหนด"],
    ["late, and its secret is gone", { state: "not_configured", late: true }, "ช้ากว่ากำหนด"],
    ["late, and its last run crashed", { state: "late", late: true, lastRunResult: "crashed" }, "ช้ากว่ากำหนด"],
    ["crashed", { state: "failing", lastRunResult: "crashed" }, "ใช้งานไม่ได้"],
  ])("names the cron: %s", (_name, fields, said) => {
    expect(text(banner(health([service("slipok")], cron(fields))))).toContain(`งานสรุปยอดค้างรายวัน ${said} (รันล่าสุด 6 ธ.ค. 2569 16:00 )`);
  });
});

describe("the panel", () => {
  it("a failing service: state, last success, last failure, the reason with its number, what to do", () => {
    const t = text(panel(health([failing("slipok")])));
    expect(t).toContain("SlipOK");
    expect(t).toContain("ใช้งานไม่ได้");
    expect(t).toContain("สำเร็จล่าสุด 5 ธ.ค. 2569 21:40");
    expect(t).toContain("ล้มเหลวล่าสุด 6 ธ.ค. 2569 09:12");
    expect(t).toContain("(429)");
    expect(t).toContain("ต้องทำอะไร");
  });

  it("every failure code has its own Thai reason, and a step while the service is failing", () => {
    const reasons = FAILURE_CODES.filter((c) => c !== "crashed" && c !== "not_configured").map((failureCode) => {
      const html = panel(health([failing("typhoon", { failureCode, failureStatus: null })]));
      expect(html, failureCode).toContain("ต้องทำอะไร");
      expect(html).not.toContain(failureCode);
      expect(text(html)).not.toMatch(/undefined|null/);
      return text(html);
    });
    expect(new Set(reasons).size).toBe(reasons.length);
  });

  it("a rejected key: the place that issues it, which for LINE is not the place that shows the quota", () => {
    const step = (key: ServiceStatus["key"], failureCode: ServiceStatus["failureCode"]) =>
      text(panel(health([failing(key, { failureCode })]))).split("ต้องทำอะไร")[1];
    expect(step("line", "key_rejected")).toContain("LINE Developers Console");
    expect(step("line", "key_rejected")).toContain("Messaging API");
    expect(step("line", "key_rejected")).not.toContain("Official Account Manager");
    expect(step("line", "limit_reached")).toContain("LINE Official Account Manager");
    expect(step("slipok", "key_rejected")).toContain("เว็บ SlipOK");
  });

  it.each([["unknown", "moved_away"], ["missing", null]])("a failure code that is %s: a neutral line, not the provider's fault", (_name, code) => {
    const t = text(panel(health([failing("slipok", { failureCode: code as never, failureStatus: null })])));
    expect(t).toContain("ไม่ทราบสาเหตุ");
    expect(t).toContain("ดู Logs ที่ Vercel");
    expect(t).not.toContain("รอผู้ให้บริการ");
    expect(t).not.toMatch(/undefined|null|moved_away/);
  });

  it("a failure that is over is history: its reason stays, no step", () => {
    const t = text(panel(health([service("slipok", { lastFailureAt: FAILURE, failureCode: "key_rejected", failureStatus: 401 })])));
    expect(t).toContain("ปกติ");
    expect(t).toContain("(401)");
    expect(t).not.toContain("ต้องทำอะไร");
  });

  it("no key and never called read as the ticket says", () => {
    expect(text(panel(health([service("cloudinary", { state: "not_configured" })])))).toContain("ยังไม่ตั้งค่า");
    const never = text(panel(health([service("cloudinary", { state: "never_called", lastSuccessAt: null })])));
    expect(never).toContain("ยังไม่มีการเรียก");
    expect(never).toContain("สำเร็จล่าสุด -");
  });

  it("a key added since: says that it was missing then and is there now", () => {
    const t = text(panel(health([service("typhoon", { state: "never_called", lastSuccessAt: null, lastFailureAt: FAILURE, failureCode: "not_configured" })])));
    expect(t).toContain("ยังไม่มีการเรียก");
    expect(t).toContain("ตอนนั้นยังไม่ได้ตั้งค่า");
    expect(t).toContain("ตอนนี้ตั้งค่าแล้ว");
  });

  it.each<[string, Partial<CronHealth>, string[]]>([
    ["ok", {}, ["ปกติ", "รันล่าสุด 6 ธ.ค. 2569 16:00", "สำเร็จ", "ส่ง 14 ราย", "ผิดพลาด 0 ราย"]],
    ["with errors", { state: "with_errors", lastRunResult: "with_errors", lastRunCounts: { processed: 3, failedUsers: 2, linePushFailed: 0 } }, ["ผู้ใช้ทุกวัน เวลา 16:00 น. มีบางรายผิดพลาด", "เสร็จ แต่มีบางรายผิดพลาด", "ส่ง 3 ราย", "ผิดพลาด 2 ราย", "อาจไม่ได้รับสรุปของวันนั้น"]],
    ["with errors for every user", { state: "with_errors", lastRunResult: "with_errors", lastRunCounts: { processed: 0, failedUsers: 4, linePushFailed: 0 } }, ["เสร็จ แต่ส่งไม่สำเร็จเลยสักราย", "ผิดพลาด 4 ราย"]],
    ["a result this version does not know", { state: "unknown", lastRunResult: "paused" as never }, ["ไม่ทราบผล", "ดู Logs ที่ Vercel"]],
    ["no result", { state: "unknown", lastRunResult: null }, ["ไม่ทราบผล", "ดู Logs ที่ Vercel"]],
    ["LINE refused some", { lastRunCounts: { processed: 3, failedUsers: 0, linePushFailed: 1 } }, ["ส่งทาง LINE ไม่ได้ 1 ราย"]],
    ["crashed", { state: "failing", lastRunResult: "crashed" }, ["ใช้งานไม่ได้", "หยุดกลางคัน", "ต้องทำอะไร"]],
    ["late", { state: "late", late: true }, ["ช้ากว่ากำหนด", "ต้องทำอะไร", "ครบ 26 ชั่วโมงแล้วยังไม่มีการรันครั้งใหม่"]],
    ["late without its secret", { state: "not_configured", late: true }, ["ยังไม่ตั้งค่า", "ช้ากว่ากำหนด", "ต้องทำอะไร"]],
    ["never run", { state: "never_called", lastRunAt: null, lastRunResult: null, lastRunCounts: null }, ["ยังไม่มีการเรียก", "รันล่าสุด -"]],
  ])("the cron: %s", (_name, fields, said) => {
    const t = text(panel(health([], cron(fields))));
    for (const s of said) expect(t).toContain(s);
  });

  it("while it tries again: the message and the button stay, and the button keeps the focus", () => {
    const html = panel(null, "อ่านสถานะบริการไม่ได้", true);
    expect(text(html)).toContain("อ่านสถานะบริการไม่ได้");
    expect(html).toMatch(/<button[^>]*aria-disabled="true"[^>]*>กำลังลองอีกครั้ง/);
    // `disabled` would drop the focus.
    expect(html).not.toMatch(/<button[^>]* disabled/);
  });

  it("a read that failed: the message and a button, no card and no state", () => {
    const html = panel(null, "อ่านสถานะบริการไม่ได้");
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("อ่านสถานะบริการไม่ได้");
    expect(text(html)).toContain("ลองอีกครั้ง");
    expect(html).not.toContain("SlipOK");
  });
});

// #37: the button, the figure of each provider and what a check says.
describe("the quota", () => {
  const CHECKED = "2026-12-06T10:01:00.000Z"; // 17:01 in Bangkok
  const NOW = new Date("2026-12-06T11:00:00.000Z");
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());

  const withFigure = (key: ServiceStatus["key"], quota: ServiceStatus["quota"], quotaCheckedAt = CHECKED) =>
    health([service(key, { quota, quotaCheckedAt })]);
  const good = (key: QuotaCheck["key"]): QuotaCheck => ({ key, ok: true, quota: { used: 1, unit: "messages" }, quotaCheckedAt: CHECKED });
  const bad = (key: QuotaCheck["key"], failureCode: QuotaFailureCode, failureStatus: number | null = null): QuotaCheck => ({ key, ok: false, failureCode, failureStatus });
  const button = (html: string) => html.match(/<button[^>]*>.*?<\/button>/)?.[0] ?? "";

  it.each<[string, ServiceStatus["key"], ServiceStatus["quota"], string[], string[]]>([
    ["LINE with a limit", "line", { used: 1120, limit: 15000, unit: "messages" }, ["เหลือ 13,880 ข้อความ", "ส่งแล้ว 1,120 จาก 15,000 ข้อความเดือนนี้"], ["ไม่จำกัด"]],
    ["LINE past its limit", "line", { used: 205, limit: 200, unit: "messages" }, ["เหลือ 0 ข้อความ", "ส่งแล้ว 205 จาก 200 ข้อความเดือนนี้"], ["-5"]],
    ["LINE without a limit", "line", { used: 120, unit: "messages" }, ["ไม่จำกัดจำนวน", "ส่งแล้ว 120 ข้อความเดือนนี้"], ["เหลือ", "จาก"]],
    ["SlipOK", "slipok", { remaining: 12480, used: 0, unit: "slips" }, ["เหลือ 12,480 สลิป"], ["เกิน"]],
    ["SlipOK past its package", "slipok", { remaining: 0, used: 1500, unit: "slips" }, ["เหลือ 0 สลิป", "ใช้เกินแพ็กเกจไปแล้ว 1,500 สลิป"], []],
    ["Cloudinary", "cloudinary", { used: 1.1, limit: 25, unit: "credits" }, ["เหลือ 23.9 เครดิต", "ใช้ไป 1.1 จาก 25 เครดิต"], []],
    ["Cloudinary without a limit", "cloudinary", { used: 1234.5, unit: "credits" }, ["ใช้ไป 1,234.5 เครดิต", "Cloudinary ไม่ได้แจ้งเพดาน"], ["เหลือ", "จาก"]],
  ])("%s: what is left, what it counts, when it was read", (_name, key, quota, said, unsaid) => {
    const t = text(panel(withFigure(key, quota))).split("โควตา ")[1];
    for (const s of [...said, "ตรวจเมื่อ 6 ธ.ค. 2569 17:01"]) expect(t).toContain(s);
    for (const s of [...unsaid, "undefined", "NaN"]) expect(t).not.toContain(s);
  });

  it("LINE's figure of an earlier month does not say this month", () => {
    const t = text(panel(withFigure("line", { used: 120, limit: 200, unit: "messages" }, "2026-11-30T16:59:00.000Z")));
    expect(t).toContain("ข้อความในเดือนที่ตรวจ");
    expect(t).not.toContain("เดือนนี้");
    // 17:00 UTC on the 30th is the 1st in Bangkok.
    expect(text(panel(withFigure("line", { used: 120, limit: 200, unit: "messages" }, "2026-11-30T17:00:00.000Z")))).toContain("ข้อความเดือนนี้");
  });

  it("Typhoon tells no quota: where to look, never a figure; the others say it only when a check failed", () => {
    expect(text(panel(health([service("typhoon")])))).toContain("โควตา ดูที่เว็บ Typhoon");
    expect(text(panel(health([service("line")])))).toContain("โควตา ยังไม่เคยตรวจ");
  });

  it("every reason of a failed check is in Thai, its own, with where to look", () => {
    const codes: QuotaFailureCode[] = ["limit_reached", "key_rejected", "timeout", "unreachable", "provider_error", "unreadable"];
    const said = codes.map((code) => {
      const t = text(panel(health([service("cloudinary")]), "", false, { ...IDLE, checks: [bad("cloudinary", code, 418)] })).split("โควตา ").slice(1).join(" ");
      expect(t).toContain("ตรวจครั้งล่าสุดไม่สำเร็จ");
      expect(t).toContain("(418)");
      expect(t).toContain("ดูเองได้ที่เว็บ Cloudinary");
      expect(t).not.toContain(code);
      return t;
    });
    expect(new Set(said).size).toBe(codes.length);
  });

  it("a failed check beside an old figure: both, and the old figure keeps its old time", () => {
    const t = text(panel(withFigure("line", { used: 120, limit: 200, unit: "messages" }, "2026-12-05T03:00:00.000Z"), "", false, { ...IDLE, checks: [bad("line", "timeout")] }));
    expect(t).toContain("เหลือ 80 ข้อความ");
    expect(t).toContain("ตรวจเมื่อ 5 ธ.ค. 2569 10:00");
    expect(t).toContain("ตรวจครั้งล่าสุดไม่สำเร็จ");
  });

  it("a check without a key says that, not that it failed", () => {
    const t = text(panel(health([service("slipok", { state: "not_configured" })]), "", false, { ...IDLE, checks: [bad("slipok", "not_configured")] }));
    expect(t).toContain("ตรวจไม่ได้เพราะยังไม่ได้ตั้งค่าคีย์");
    expect(t).not.toContain("ไม่สำเร็จ");
  });

  it("the button: there with the cards only", () => {
    expect(button(panel(health([service("line")])))).toContain("ตรวจโควตาตอนนี้");
    expect(panel(null)).not.toContain("<button");
    expect(panel(null, "อ่านสถานะบริการไม่ได้")).not.toContain("ตรวจโควตา");
  });

  it("while it checks: the button stays, keeps the focus and says so; the wait is announced", () => {
    const html = panel(health([service("line")]), "", false, { ...IDLE, busy: true });
    expect(button(html)).toMatch(/aria-disabled="true"[^>]*>กำลังตรวจโควตา/);
    // `disabled` would drop the focus.
    expect(button(html)).not.toMatch(/ disabled/);
    expect(html).toMatch(/<div role="status"[^>]*><span class="sr-only">กำลังตรวจโควตา/);
  });

  it("announces who answered and who did not, in a status box that is there and empty before", () => {
    expect(panel(health([service("line")]))).toMatch(/<div role="status"[^>]*><\/div>/);
    const checks = [good("slipok"), bad("line", "timeout"), bad("cloudinary", "not_configured")];
    const said = (list: QuotaCheck[]) => text(panel(health([]), "", false, { ...IDLE, checks: list }).match(/<div role="status"[^>]*>(.*?)<\/div>/)![1]);
    expect(said(checks)).toBe("ได้ตัวเลขใหม่: SlipOK ไม่ได้ตัวเลขใหม่: LINE, Cloudinary (ดูเหตุผลที่บริการนั้น)");
    expect(said([good("slipok"), good("line")])).toBe("ได้ตัวเลขใหม่: SlipOK, LINE");
    expect(said([bad("line", "timeout")])).toBe("ไม่ได้ตัวเลขใหม่: LINE (ดูเหตุผลที่บริการนั้น)");
  });

  it("a press that was refused or lost: the message as an alert, the cards and the button stay, no old result beside it", () => {
    const html = panel(health([service("line")]), "", false, { busy: false, error: "ตรวจโควตาถี่เกินไป", checks: [good("line")] });
    expect(html).toMatch(/role="alert"[^>]*>ตรวจโควตาถี่เกินไป/);
    expect(button(html)).toContain("ตรวจโควตาตอนนี้");
    expect(text(html)).toContain("ส่งข้อความแจ้งเตือน");
    expect(html).not.toContain("ได้ตัวเลขใหม่");
  });

  it("withQuotas: new figures go into the page's answer, a failed one leaves the old, nothing else moves", () => {
    const old = { quota: { remaining: 9, used: 0, unit: "slips" }, quotaCheckedAt: SUCCESS };
    const before = health([failing("slipok", old), service("typhoon"), service("line")]);
    const after = withQuotas(before, [bad("slipok", "timeout"), good("line")]);
    expect(after).toEqual(health([failing("slipok", old), service("typhoon"), service("line", { quota: { used: 1, unit: "messages" }, quotaCheckedAt: CHECKED })]));
  });
});
