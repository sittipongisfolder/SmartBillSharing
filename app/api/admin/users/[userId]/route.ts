import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import AuditLog from "@/models/auditLog";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit";
import { isObjectIdString } from "@/lib/validation";
import { buildPasswordResetUrl, createPasswordResetToken } from "@/lib/passwordReset";
import { isEmailConfigured, sendPasswordResetEmail } from "@/lib/mailer";
import { auditMetaForDisplay } from "@/lib/auditMeta";
import { AdminGuardBusyError, withAdminGuard } from "@/lib/adminGuard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ userId: string }> };

type UserRow = {
  _id: mongoose.Types.ObjectId;
  name: string;
  email: string;
  role?: string;
  bank?: string;
  bankAccountNumber?: string;
  promptPayPhone?: string;
  createdAt?: Date;
  disabledAt?: Date | null;
  sessionsRevokedAt?: Date | null;
  passwordChangedAt?: Date | null;
  line?: { userId?: string | null; linkedAt?: Date | null };
};

/** "1234567890" → "••••••7890": enough to tell accounts apart. */
const lastDigits = (value?: string) => (value ? `••••••${value.slice(-4)}` : "");

/** One account: its details, its bills and what it has done. */
export async function GET(_req: Request, ctx: RouteContext) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const { userId } = await ctx.params;
  if (!isObjectIdString(userId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });
  }

  await connectMongoDB();
  const user = await User.findById(userId)
    .select("name email role bank bankAccountNumber promptPayPhone createdAt disabledAt sessionsRevokedAt passwordChangedAt line")
    .lean<UserRow | null>();
  if (!user) return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });

  const oid = new mongoose.Types.ObjectId(userId);
  const [owned, joined, activity, lastLogin] = await Promise.all([
    Bill.find({ createdBy: oid })
      .select("_id title totalPrice billStatus stage createdAt participants.paymentStatus")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    Bill.find({ "participants.userId": oid, createdBy: { $ne: oid }, stage: { $ne: "draft" } })
      .select("_id title totalPrice billStatus createdAt participants")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    AuditLog.find({ $or: [{ actorId: userId }, { targetType: "user", targetId: userId }] })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean(),
    AuditLog.findOne({ actorId: userId, action: "LOGIN" }).sort({ createdAt: -1 }).select("createdAt ip").lean(),
  ]);

  return NextResponse.json({
    ok: true,
    user: {
      id: userId,
      name: user.name,
      email: user.email,
      role: user.role === "admin" ? "admin" : "user",
      bank: user.bank ?? "",
      bankAccount: lastDigits(user.bankAccountNumber),
      promptPay: lastDigits(user.promptPayPhone),
      createdAt: user.createdAt ?? null,
      suspendedAt: user.disabledAt ?? null,
      sessionsRevokedAt: user.sessionsRevokedAt ?? null,
      passwordChangedAt: user.passwordChangedAt ?? null,
      lineLinkedAt: typeof user.line?.userId === "string" ? (user.line?.linkedAt ?? null) : null,
      lastLoginAt: lastLogin?.createdAt ?? null,
      isSelf: userId === admin.id,
    },
    ownedBills: owned.map((b) => ({
      id: String(b._id),
      title: b.title,
      total: b.totalPrice,
      status: b.billStatus,
      stage: b.stage,
      createdAt: b.createdAt,
    })),
    joinedBills: joined.map((b) => {
      const mine = (b.participants as Array<{ userId?: unknown; amount?: number; paymentStatus?: string }>).find(
        (p) => String(p.userId) === userId,
      );
      return {
        id: String(b._id),
        title: b.title,
        share: mine?.amount ?? 0,
        paid: mine?.paymentStatus === "paid" || mine?.paymentStatus === "pending",
        createdAt: b.createdAt,
      };
    }),
    activity: activity.map((r) => ({
      id: String(r._id),
      action: r.action,
      actorId: r.actorId,
      actorEmail: r.actorEmail,
      targetType: r.targetType,
      targetId: r.targetId,
      ip: r.ip,
      meta: auditMetaForDisplay(r.action, r.meta),
      createdAt: r.createdAt,
    })),
  });
}

const SPLITS_BILLS = "บัญชีนี้ใช้แบ่งบิลอยู่แล้ว กรุณาสร้างบัญชีผู้ดูแลระบบแยกต่างหาก";

/**
 * True when the account created a bill (any stage), is a participant on one,
 * or has a pending or accepted friend relation in either direction. Rejected
 * and canceled relations, a LINE link and notification settings do not count.
 */
async function splitsBills(userId: string): Promise<boolean> {
  const id = new mongoose.Types.ObjectId(userId);
  const [bill, relation] = await Promise.all([
    Bill.exists({ $or: [{ createdBy: id }, { "participants.userId": id }] }),
    FriendRelation.exists({ $or: [{ requesterId: id }, { addresseeId: id }], status: { $in: ["pending", "accepted"] } }),
  ]);
  return Boolean(bill || relation);
}

type Action =
  | { action: "set-role"; role: "admin" | "user" }
  | { action: "suspend"; reason?: string }
  | { action: "restore" }
  | { action: "revoke-sessions" }
  | { action: "send-reset-link" };

/**
 * What an admin can do to an account. Every action is written to the trail.
 * An admin cannot act on their own account (no locking yourself out), and the
 * last admin cannot be demoted or suspended.
 */
export async function PATCH(req: Request, ctx: RouteContext) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const { userId } = await ctx.params;
  if (!isObjectIdString(userId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });
  }

  const body = (await req.json().catch(() => null)) as Action | null;
  const action = body?.action;
  if (!action) return NextResponse.json({ ok: false, error: "ไม่ได้ระบุสิ่งที่ต้องการทำ" }, { status: 400 });

  await connectMongoDB();
  const user = await User.findById(userId).select("name email role disabledAt").lean<UserRow | null>();
  if (!user) return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });

  const isSelf = userId === admin.id;
  const actor = { kind: "user" as const, id: admin.id, email: admin.email };
  const target = { targetType: "user" as const, targetId: userId };

  const otherAdmins = async () =>
    User.countDocuments({ role: "admin", disabledAt: null, _id: { $ne: new mongoose.Types.ObjectId(userId) } });

  // Both actions that can remove an active admin run under one lock, and read
  // the account again inside it: the count and the write cannot interleave with
  // another admin's request. (Nothing else removes an admin: no account delete.)
  // requireAdmin() decided before the wait for the lock, so the acting admin is
  // read again inside it, after the last-admin check (that refusal comes first).
  const actorRefused = async (): Promise<NextResponse | null> => {
    const actingAdmin = await User.findById(admin.id).select("role disabledAt").lean<UserRow | null>();
    if (!actingAdmin || actingAdmin.role !== "admin" || actingAdmin.disabledAt) {
      return NextResponse.json({ ok: false, error: "สำหรับผู้ดูแลระบบเท่านั้น" }, { status: 403 });
    }
    return null;
  };

  const guarded = async (run: (user: UserRow) => Promise<NextResponse>) => {
    try {
      return await withAdminGuard(async () => {
        const fresh = await User.findById(userId).select("name email role disabledAt").lean<UserRow | null>();
        if (!fresh) return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });
        return run(fresh);
      });
    } catch (error) {
      if (error instanceof AdminGuardBusyError) {
        return NextResponse.json({ ok: false, error: "ระบบกำลังประมวลผลคำสั่งอื่นอยู่ กรุณาลองอีกครั้ง" }, { status: 503 });
      }
      throw error;
    }
  };

  if (action === "set-role") {
    const role = body.role === "admin" ? "admin" : "user";
    if (isSelf) return NextResponse.json({ ok: false, error: "เปลี่ยนสิทธิ์ของตัวเองไม่ได้" }, { status: 409 });
    return guarded(async (fresh) => {
      if (role === "user" && fresh.role === "admin" && (await otherAdmins()) === 0) {
        return NextResponse.json({ ok: false, error: "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน" }, { status: 409 });
      }
      const refused = await actorRefused();
      if (refused) return refused;
      if ((fresh.role === "admin" ? "admin" : "user") === role) return NextResponse.json({ ok: true });
      // An Admin is a separate account (ADR 0001): an account that already
      // splits bills is not promoted. Read inside the lock, beside the
      // last-admin check above. The lock serialises admin actions only: a
      // User's own bill or friend write is not under it, so this read is a
      // check at this moment, not a guarantee.
      if (role === "admin" && (await splitsBills(userId))) {
        return NextResponse.json({ ok: false, error: SPLITS_BILLS }, { status: 409 });
      }
      await User.updateOne({ _id: userId }, { $set: { role } });
      await recordAudit({ actor, action: "ADMIN_ROLE_CHANGED", ...target, meta: { name: fresh.name, from: fresh.role ?? "user", to: role } });
      return NextResponse.json({ ok: true });
    });
  }

  if (action === "suspend") {
    if (isSelf) return NextResponse.json({ ok: false, error: "ระงับบัญชีของตัวเองไม่ได้" }, { status: 409 });
    return guarded(async (fresh) => {
      if (fresh.role === "admin" && (await otherAdmins()) === 0) {
        return NextResponse.json({ ok: false, error: "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อย 1 คน" }, { status: 409 });
      }
      const refused = await actorRefused();
      if (refused) return refused;
      if (fresh.disabledAt) return NextResponse.json({ ok: true });
      // The session check reads disabledAt on every request, so this signs the
      // account out everywhere at once. sessionsRevokedAt is set too, so a
      // session that made no request while suspended stays ended after a restore.
      const now = new Date();
      await User.updateOne({ _id: userId }, { $set: { disabledAt: now, sessionsRevokedAt: now, passwordChangeKeyHash: null } });
      const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
      await recordAudit({ actor, action: "ADMIN_USER_SUSPENDED", ...target, meta: { name: fresh.name, reason } });
      return NextResponse.json({ ok: true });
    });
  }

  if (action === "restore") {
    if (!user.disabledAt) return NextResponse.json({ ok: true });
    await User.updateOne({ _id: userId }, { $set: { disabledAt: null } });
    await recordAudit({ actor, action: "ADMIN_USER_RESTORED", ...target, meta: { name: user.name } });
    return NextResponse.json({ ok: true });
  }

  if (action === "revoke-sessions") {
    if (isSelf) return NextResponse.json({ ok: false, error: "ใช้ปุ่มออกจากระบบสำหรับบัญชีของตัวเอง" }, { status: 409 });
    await User.updateOne({ _id: userId }, { $set: { sessionsRevokedAt: new Date(), passwordChangeKeyHash: null } });
    await recordAudit({ actor, action: "ADMIN_SESSIONS_REVOKED", ...target, meta: { name: user.name } });
    return NextResponse.json({ ok: true });
  }

  if (action === "send-reset-link") {
    const noEmail = () => NextResponse.json({ ok: false, error: "ยังไม่ได้ตั้งค่าการส่งอีเมล จึงส่งลิงก์ไม่ได้" }, { status: 503 });
    // Checked before a token is written, so this refusal leaves the user's own
    // pending link alone. A send that fails later has already replaced that
    // link, and the new one is cleared so no unsent link stays usable.
    if (!isEmailConfigured()) return noEmail();
    const { rawToken, hashedToken, expiresAt } = createPasswordResetToken();
    await User.updateOne({ _id: userId }, { $set: { resetPasswordToken: hashedToken, resetPasswordExpiresAt: expiresAt } });
    const clearToken = () => User.updateOne({ _id: userId }, { $set: { resetPasswordToken: null, resetPasswordExpiresAt: null } });
    try {
      const result = await sendPasswordResetEmail({ to: user.email, name: user.name, resetUrl: buildPasswordResetUrl(rawToken) });
      if (!result.delivered) {
        await clearToken();
        return noEmail();
      }
    } catch (error) {
      console.error("Admin reset link failed:", error);
      await clearToken();
      return NextResponse.json({ ok: false, error: "ส่งอีเมลไม่สำเร็จ กรุณาลองอีกครั้ง" }, { status: 502 });
    }
    await recordAudit({ actor, action: "ADMIN_RESET_LINK_SENT", ...target, meta: { name: user.name } });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ ok: false, error: "ไม่รู้จักคำสั่งนี้" }, { status: 400 });
}
