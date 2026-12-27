import { NextResponse } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { serviceConfig } from "@/lib/serviceConfig";
import { deriveState, isCronLate, type HealthAnswer, type OutsideService } from "@/lib/serviceHealth";
import ServiceHealth, { type IServiceHealth } from "@/models/serviceHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SERVICES: OutsideService[] = ["slipok", "typhoon", "line", "cloudinary"];
const NO_STORE = { headers: { "Cache-Control": "no-store" } };
const iso = (at?: Date) => at?.toISOString() ?? null;

/** What the status rows say. Reads the database only and calls no service. */
export async function GET() {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  try {
    await connectMongoDB();
    const rows = await ServiceHealth.find().lean<IServiceHealth[]>();
    return NextResponse.json({ ok: true, ...answerFrom(rows, new Date()) }, NO_STORE);
  } catch (error) {
    // The name only: a database error's text can hold an address.
    console.error("Service status read failed:", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ ok: false, error: "อ่านสถานะบริการไม่ได้ กรุณาลองอีกครั้ง" }, { status: 500, ...NO_STORE });
  }
}

/** Field by field, so nothing else that a row may hold gets out. */
function answerFrom(rows: IServiceHealth[], now: Date): HealthAnswer {
  const configured = serviceConfig();
  const rowOf = (key: IServiceHealth["_id"]) => rows.find((row) => row._id === key) ?? null;

  const services = SERVICES.map((key) => {
    const row = rowOf(key);
    const { used, limit, remaining, unit } = row?.quota ?? {};
    return {
      key,
      state: deriveState(row, configured[key], now),
      lastSuccessAt: iso(row?.lastSuccessAt),
      lastFailureAt: iso(row?.lastFailureAt),
      failureCode: row?.lastFailureCode ?? null,
      failureStatus: row?.lastFailureStatus ?? null,
      quota: row?.quota ? { used, limit, remaining, unit } : null,
      quotaCheckedAt: iso(row?.quotaCheckedAt),
    };
  });

  const cron = rowOf("daily-cron");
  const counts = cron?.lastRunCounts;
  return {
    services,
    cron: {
      key: "daily-cron",
      state: deriveState(cron, configured["daily-cron"], now),
      late: isCronLate(cron, now),
      lastRunAt: iso(cron?.lastRunAt),
      lastRunResult: cron?.lastRunResult ?? null,
      lastRunCounts: counts
        ? { processed: counts.processed, failedUsers: counts.failedUsers, linePushFailed: counts.linePushFailed }
        : null,
    },
  };
}
