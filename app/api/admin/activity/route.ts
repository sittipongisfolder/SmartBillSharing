import { NextResponse } from "next/server";
import { connectMongoDB } from "@/lib/mongodb";
import AuditLog, { AUDIT_ACTIONS } from "@/models/auditLog";
import User from "@/models/user";
import { auditMetaForDisplay } from "@/lib/auditMeta";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit";
import { AUDIT_GROUPS, auditActionLabel } from "@/lib/auditLabels";
import { escapeRegex } from "@/lib/validation";
import { bangkokDayRange, csvCell, toInt } from "@/lib/adminQuery";

const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The most rows a CSV export holds. */
const EXPORT_LIMIT = 5000;


/**
 * The audit trail, newest first. Filters: action or group, the person
 * involved (`actor`: a user id matches rows they did or that were done to
 * their account; otherwise part of an email), what it was done to (`targetType`,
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
    if (actor === "system" || actor.startsWith("guest:")) {
      match.$or = [{ actorId: actor }];
    } else if (OBJECT_ID.test(actor)) {
      match.$or = [{ actorId: actor }, { targetType: "user", targetId: actor }];
    } else {
      // Part of an email: rows by those people, rows done to their accounts,
      // and failed sign-ins typed with that address.
      const pattern = { $regex: escapeRegex(actor), $options: "i" };
      const ids = (await User.find({ email: pattern }).select("_id").limit(50).lean()).map((u) => String(u._id));
      match.$or = [
        { actorEmail: pattern },
        { "meta.email": pattern },
        ...(ids.length ? [{ actorId: { $in: ids } }, { targetType: "user", targetId: { $in: ids } }] : []),
      ];
    }
  }
  if (targetType === "bill" || targetType === "user" || targetType === "system") match.targetType = targetType;
  if (targetId && targetId.length <= 40) match.targetId = targetId;

  // Dates are days in Bangkok (UTC+7), as the page shows them.
  const range = bangkokDayRange(from, to);
  if (range) match.createdAt = range;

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
        auditMetaForDisplay(r.action, r.meta),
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
      meta: auditMetaForDisplay(r.action, r.meta),
      createdAt: r.createdAt,
    })),
  });
}
