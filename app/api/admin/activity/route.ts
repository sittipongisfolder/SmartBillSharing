import { NextResponse } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import AuditLog, { AUDIT_ACTIONS } from "@/models/auditLog";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit";
import { AUDIT_GROUPS, auditActionLabel } from "@/lib/auditLabels";
import { escapeRegex } from "@/lib/validation";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const toInt = (v: string | null, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};

/** The most rows a CSV export holds. */
const EXPORT_LIMIT = 5000;

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value);
  // A cell starting with = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * The audit trail, newest first. Filters: action or group, who did it
 * (`actor`: an id, or part of an email), what it was done to (`targetType`,
 * `targetId`), and a date range. `format=csv` downloads the rows instead.
 */
export async function GET(req: Request) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  await connectMongoDB();
  const url = new URL(req.url);

  const action = url.searchParams.get("action")?.trim() ?? "";
  const group = url.searchParams.get("group")?.trim() ?? "";
  const actor = url.searchParams.get("actor")?.trim().slice(0, 100) ?? "";
  const targetType = url.searchParams.get("targetType")?.trim() ?? "";
  const targetId = url.searchParams.get("targetId")?.trim() ?? "";
  const from = url.searchParams.get("from")?.trim() ?? "";
  const to = url.searchParams.get("to")?.trim() ?? "";
  const format = url.searchParams.get("format") === "csv" ? "csv" : "json";

  const page = Math.max(1, toInt(url.searchParams.get("page"), 1));
  const limit = Math.min(100, Math.max(10, toInt(url.searchParams.get("limit"), 25)));

  const match: Record<string, unknown> = {};
  if ((AUDIT_ACTIONS as readonly string[]).includes(action)) {
    match.action = action;
  } else {
    const g = AUDIT_GROUPS.find((x) => x.key === group);
    if (g) match.action = { $in: g.actions };
  }
  if (actor) {
    match.$or = OBJECT_ID.test(actor) || actor === "system" || actor.startsWith("guest:")
      ? [{ actorId: actor }]
      : [{ actorEmail: { $regex: escapeRegex(actor), $options: "i" } }, { "meta.email": { $regex: escapeRegex(actor), $options: "i" } }];
  }
  if (targetType === "bill" || targetType === "user" || targetType === "system") match.targetType = targetType;
  if (targetId && targetId.length <= 40) match.targetId = targetId;

  // Dates are days in Bangkok (UTC+7), as the page shows them.
  const range: Record<string, Date> = {};
  if (/^\d{4}-\d{2}-\d{2}$/.test(from)) range.$gte = new Date(`${from}T00:00:00+07:00`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(to)) range.$lt = new Date(new Date(`${to}T00:00:00+07:00`).getTime() + 24 * 60 * 60 * 1000);
  if (Object.keys(range).length) match.createdAt = range;

  if (format === "csv") {
    const rows = await AuditLog.find(match).sort({ createdAt: -1 }).limit(EXPORT_LIMIT).lean();
    await recordAudit({
      actor: { kind: "user", id: admin.id, email: admin.email },
      action: "ADMIN_AUDIT_EXPORTED",
      targetType: "system",
      meta: { rows: rows.length, filters: { action, group, actor, targetType, targetId, from, to } },
    });
    const header = ["time", "action", "action_th", "actor_id", "actor_email", "target_type", "target_id", "ip", "details"];
    const lines = rows.map((r) =>
      [
        new Date(r.createdAt).toISOString(),
        r.action,
        auditActionLabel(r.action),
        r.actorId,
        r.actorEmail,
        r.targetType,
        r.targetId,
        r.ip,
        r.meta,
      ]
        .map(csvCell)
        .join(","),
    );
    // The byte-order mark lets Excel read the Thai text as UTF-8.
    const body = "﻿" + [header.join(","), ...lines].join("\r\n");
    const stamp = new Date().toISOString().slice(0, 10);
    return new NextResponse(body, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="smartbill-audit-${stamp}.csv"`,
        "cache-control": "no-store",
      },
    });
  }

  const [total, items] = await Promise.all([
    AuditLog.countDocuments(match),
    AuditLog.find(match)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
  ]);

  return NextResponse.json({
    ok: true,
    page,
    limit,
    total,
    items: items.map((r) => ({
      id: String(r._id),
      action: r.action,
      actorId: r.actorId,
      actorEmail: r.actorEmail,
      targetType: r.targetType,
      targetId: r.targetId,
      ip: r.ip,
      userAgent: r.userAgent,
      meta: r.meta ?? {},
      createdAt: r.createdAt,
    })),
  });
}
