import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { connectMongoDB } from "@/lib/mongodb";
import User from "@/models/user";
import Bill from "@/models/bill";
import FriendRelation from "@/models/friendRelation";
import AuditLog, { AUDIT_RETENTION_DAYS } from "@/models/auditLog";
import { isAdminUser, requireAdmin } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit";
import { isObjectIdString } from "@/lib/validation";
import { buildPasswordResetUrl, createPasswordResetToken } from "@/lib/passwordReset";
import { isEmailConfigured, sendPasswordResetEmail } from "@/lib/mailer";
import { auditMetaForDisplay } from "@/lib/auditMeta";
import {
  ALREADY_DELETED,
  BUSY,
  actorRefused,
  deletedRefusal,
  lastAdminRefused,
  refusal,
  withGuardedAccount,
  type GuardedAccount,
  type Refused,
} from "@/lib/adminAccountGuard";
import { eraseAccount, type EraseProgress, type EraseRefusal } from "@/lib/eraseAccount";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ userId: string }> };

/**
 * The account id in the address, in the one spelling that ids are stored in and
 * compared by: the same id in capitals is the same account.
 */
const accountIdOf = async (ctx: RouteContext) => (await ctx.params).userId.toLowerCase();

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
  deletedAt?: Date | null;
  passwordChangedAt?: Date | null;
  line?: { userId?: string | null; linkedAt?: Date | null };
};

/** "1234567890" → "••••••7890": enough to tell accounts apart. */
const lastDigits = (value?: string) => (value ? `••••••${value.slice(-4)}` : "");

/** One account: its details, its bills and what it has done. */
export async function GET(_req: Request, ctx: RouteContext) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const userId = await accountIdOf(ctx);
  if (!isObjectIdString(userId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });
  }

  await connectMongoDB();
  const user = await User.findById(userId)
    .select("name email role bank bankAccountNumber promptPayPhone createdAt disabledAt sessionsRevokedAt deletedAt passwordChangedAt line")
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
      deletedAt: user.deletedAt ?? null,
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
 * last admin cannot be demoted or suspended. A deleted account is refused: by
 * the check below, and by each write for one deleted since it was read.
 */
export async function PATCH(req: Request, ctx: RouteContext) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const userId = await accountIdOf(ctx);
  if (!isObjectIdString(userId)) {
    return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });
  }

  const body = (await req.json().catch(() => null)) as Action | null;
  const action = body?.action;
  if (!action) return NextResponse.json({ ok: false, error: "ไม่ได้ระบุสิ่งที่ต้องการทำ" }, { status: 400 });

  await connectMongoDB();
  const user = await User.findById(userId).select("name email role disabledAt deletedAt").lean<UserRow | null>();
  if (!user) return NextResponse.json({ ok: false, error: "ไม่พบผู้ใช้นี้" }, { status: 404 });
  if (user.deletedAt) return deletedRefusal();

  const isSelf = userId === admin.id;
  const actor = { kind: "user" as const, id: admin.id, email: admin.email };
  const target = { targetType: "user" as const, targetId: userId };
  const notDeleted = { _id: userId, deletedAt: null };

  if (action === "set-role") {
    const role = body.role === "admin" ? "admin" : "user";
    if (isSelf) return NextResponse.json({ ok: false, error: "เปลี่ยนสิทธิ์ของตัวเองไม่ได้" }, { status: 409 });
    return withGuardedAccount(userId, async (fresh) => {
      const refused = (role === "user" ? await lastAdminRefused(userId, fresh) : null) ?? (await actorRefused(admin.id));
      if (refused) return refusal(refused.status, refused.error);
      if ((fresh.role === "admin" ? "admin" : "user") === role) return NextResponse.json({ ok: true });
      // An Admin is a separate account (ADR 0001): an account that already
      // splits bills is not promoted. Read inside the lock, beside the
      // last-admin check above. The lock serialises admin actions only: a
      // User's own bill or friend write is not under it, so this read is a
      // check at this moment, not a guarantee.
      if (role === "admin" && (await splitsBills(userId))) {
        return NextResponse.json({ ok: false, error: SPLITS_BILLS }, { status: 409 });
      }
      const { matchedCount } = await User.updateOne(notDeleted, { $set: { role } });
      if (matchedCount === 0) return deletedRefusal();
      await recordAudit({ actor, action: "ADMIN_ROLE_CHANGED", ...target, meta: { name: fresh.name, from: fresh.role ?? "user", to: role } });
      return NextResponse.json({ ok: true });
    });
  }

  if (action === "suspend") {
    if (isSelf) return NextResponse.json({ ok: false, error: "ระงับบัญชีของตัวเองไม่ได้" }, { status: 409 });
    return withGuardedAccount(userId, async (fresh) => {
      const refused = (await lastAdminRefused(userId, fresh)) ?? (await actorRefused(admin.id));
      if (refused) return refusal(refused.status, refused.error);
      if (fresh.disabledAt) return NextResponse.json({ ok: true });
      // The session check reads disabledAt on every request, so this signs the
      // account out everywhere at once. sessionsRevokedAt is set too, so a
      // session that made no request while suspended stays ended after a restore.
      const now = new Date();
      const { matchedCount } = await User.updateOne(notDeleted, { $set: { disabledAt: now, sessionsRevokedAt: now, passwordChangeKeyHash: null } });
      if (matchedCount === 0) return deletedRefusal();
      const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 200) : "";
      await recordAudit({ actor, action: "ADMIN_USER_SUSPENDED", ...target, meta: { name: fresh.name, reason } });
      return NextResponse.json({ ok: true });
    });
  }

  if (action === "restore") {
    if (!user.disabledAt) return NextResponse.json({ ok: true });
    const { matchedCount } = await User.updateOne(notDeleted, { $set: { disabledAt: null } });
    if (matchedCount === 0) return deletedRefusal();
    await recordAudit({ actor, action: "ADMIN_USER_RESTORED", ...target, meta: { name: user.name } });
    return NextResponse.json({ ok: true });
  }

  if (action === "revoke-sessions") {
    if (isSelf) return NextResponse.json({ ok: false, error: "ใช้ปุ่มออกจากระบบสำหรับบัญชีของตัวเอง" }, { status: 409 });
    const { matchedCount } = await User.updateOne(notDeleted, { $set: { sessionsRevokedAt: new Date(), passwordChangeKeyHash: null } });
    if (matchedCount === 0) return deletedRefusal();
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
    const { matchedCount } = await User.updateOne(notDeleted, { $set: { resetPasswordToken: hashedToken, resetPasswordExpiresAt: expiresAt } });
    if (matchedCount === 0) return deletedRefusal();
    const clearToken = () => User.updateOne(notDeleted, { $set: { resetPasswordToken: null, resetPasswordExpiresAt: null } });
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

const DELETE_STOPPED = "ลบไม่เสร็จเพราะระบบขัดข้อง กรุณาสั่งลบอีกครั้ง";
const LAST_STEP_STOPPED = "ลบบัญชีแล้ว แต่ขั้นตอนสุดท้ายไม่เสร็จเพราะระบบขัดข้อง กรุณาสั่งลบอีกครั้ง";
const LATE_PICTURE_FAILED = "ลบรูปที่เข้ามาภายหลังไม่สำเร็จ กรุณาสั่งลบอีกครั้ง";
const PARTLY_DELETED = "ข้อมูลบางส่วนถูกลบไปแล้ว";
const MAYBE_DELETED = "ข้อมูลบางส่วนอาจถูกลบไปแล้ว";
const SUSPENDED_NOW = "ขณะนี้บัญชีนี้ถูกระงับอยู่ หากจะไม่ลบต่อ ให้กด \"คืนสิทธิ์การใช้งาน\"";
const WAITS_FOR_ADMIN = "แล้วสั่งลบอีกครั้ง";

/**
 * Why an erasure stopped, in words for the Admin. The answer adds that a part is
 * gone, or may be; no text says that nothing was changed. The page lists the bills.
 */
const REFUSALS: Record<Exclude<EraseRefusal, "not-allowed">, { status: number; error: string }> = {
  "open-money": { status: 409, error: `บัญชีนี้ยังมียอดค้างในบิล กรุณาปิดยอดในบิลเหล่านี้ก่อน ${WAITS_FOR_ADMIN}` },
  "open-trip": { status: 409, error: `บัญชีนี้ยังอยู่ในทริปที่โอนกันไม่ครบ ต้องให้คนในทริปสรุปและโอนให้ครบก่อน ${WAITS_FOR_ADMIN}` },
  "picture-shared": { status: 409, error: `รูปของบัญชีนี้ถูกใช้ในบิลของคนอื่นด้วย ต้องลบบิลเหล่านี้ หรือแก้รูปในฐานข้อมูลก่อน ${WAITS_FOR_ADMIN}` },
  "picture-unclear": { status: 409, error: `ข้อมูลรูปในบิลเหล่านี้ไม่ชัดเจนว่าเป็นรูปใด ต้องแก้ในฐานข้อมูลหรือลบบิลก่อน ${WAITS_FOR_ADMIN}` },
  "picture-failed": { status: 502, error: "ลบรูปไม่สำเร็จ บัญชีจึงยังไม่ถูกลบ กรุณาสั่งลบอีกครั้ง" },
  "changed-meanwhile": { status: 409, error: "ข้อมูลของบัญชีนี้เพิ่งเปลี่ยนระหว่างลบ กรุณาสั่งลบอีกครั้ง" },
};

/** Whether a deletion's audit row is missing, and not because its year has passed. */
async function deletionUnrecorded(userId: string, deletedAt: Date): Promise<boolean> {
  if (Date.now() - deletedAt.getTime() > AUDIT_RETENTION_DAYS * 24 * 60 * 60 * 1000) return false;
  return !(await AuditLog.exists({ action: "ADMIN_USER_DELETED", targetType: "user", targetId: userId }));
}

/**
 * Deletes an account at the person's request: erases their data and leaves a
 * tombstone (lib/eraseAccount.ts, docs/adr/0002). It cannot be undone, so the
 * Admin types the account's email and it is compared exactly as stored.
 *
 * A run that stopped half way is finished by the same request again. The audit
 * row is the last thing written: while it is missing, a deleted account is not
 * finished either.
 *
 * On an account that is deleted already the clean-up runs once more, for what a
 * request under way then has stored since, and the answer stays 409. No email is
 * compared there: the row has none any more, and nothing goes but what the first
 * request was confirmed for.
 */
export async function DELETE(req: Request, ctx: RouteContext) {
  const admin = await requireAdmin();
  if (!isAdminUser(admin)) return admin;

  const userId = await accountIdOf(ctx);
  if (!isObjectIdString(userId)) return refusal(404, "ไม่พบผู้ใช้นี้");
  if (userId === admin.id) return refusal(409, "ลบบัญชีของตัวเองไม่ได้");

  const body = (await req.json().catch(() => null)) as { confirmEmail?: unknown } | null;
  const typed = body?.confirmEmail;

  const record = (action: "ADMIN_USER_DELETED" | "ADMIN_USER_DELETE_STOPPED", counts: EraseProgress) =>
    recordAudit({
      actor: { kind: "user", id: admin.id, email: admin.email },
      action,
      targetType: "user",
      targetId: userId,
      meta: { ...counts },
    });

  // Kept while the erasure works, so that one which stopped is told and recorded as far as it got.
  const progress: EraseProgress = { bills: 0, drafts: 0, pictures: 0 };
  const partly = () => progress.bills + progress.drafts + progress.pictures > 0;

  /**
   * A refusal says when the account is suspended: a run that was killed after
   * closing it leaves it so, and nothing else shows that. `deleted` says that the
   * account itself is gone: the page then has no button to order this again.
   */
  const stopped = async ({ status, error }: Refused, more: { changed?: boolean; bills?: unknown[] } = {}) => {
    const now = await User.findById(userId).select("disabledAt deletedAt").lean<UserRow | null>().catch(() => null);
    const deleted = Boolean(now?.deletedAt);
    const suspended = !deleted && Boolean(now?.disabledAt);
    if (deleted && error === DELETE_STOPPED) {
      return NextResponse.json({ ok: false, error: LAST_STEP_STOPPED, ...more, deleted }, { status });
    }
    const gone = partly() ? PARTLY_DELETED : more.changed ? MAYBE_DELETED : "";
    const text = [error, gone, suspended ? SUSPENDED_NOW : ""].filter(Boolean).join(" · ");
    return NextResponse.json({ ok: false, error: text, ...more, ...(deleted ? { deleted } : {}) }, { status });
  };

  const remove = async (account: GuardedAccount, held: () => Promise<boolean>) => {
    const again = Boolean(account.deletedAt);
    if (!again && (typeof typed !== "string" || typed === "" || typed !== account.email)) {
      return stopped({ status: 400, error: "อีเมลที่พิมพ์ไม่ตรงกับอีเมลของบัญชีนี้ จึงยังไม่ได้ลบ" });
    }
    const mayNot = async () => (await lastAdminRefused(userId, account)) ?? (await actorRefused(admin.id));
    const refused = await mayNot();
    if (refused) return refusal(refused.status, refused.error);

    // Asked again just before the account goes. Pictures can take longer than
    // the lock lasts, and without the lock another admin may have been removed
    // since. The lock first: while it is ours, nobody else has decided anything.
    const late: { refused?: Refused | null } = {};
    const stillAllowed = async () => {
      late.refused = (await held()) ? await mayNot() : { status: 503, error: BUSY };
      return !late.refused;
    };

    const result = await eraseAccount(userId, { stillAllowed, progress });
    if (result.refused) {
      const { reason, changed, bills, trips = [] } = result;
      if (partly()) await record("ADMIN_USER_DELETE_STOPPED", progress);
      const why = reason === "not-allowed" ? late.refused! : REFUSALS[reason];
      const named = trips.length > 0 ? ` (${trips.join(", ")})` : "";
      const lateWhy = reason === "picture-failed" ? LATE_PICTURE_FAILED : why.error + named;
      return stopped({ ...why, error: again ? `${ALREADY_DELETED} · ${lateWhy}` : lateWhy }, { changed, bills });
    }
    if (account.deletedAt && !(await deletionUnrecorded(userId, account.deletedAt))) {
      return NextResponse.json({ ok: false, error: ALREADY_DELETED, deleted: true }, { status: 409 });
    }

    if (!(await record("ADMIN_USER_DELETED", result.counts))) {
      const error = "ลบบัญชีแล้ว แต่บันทึกประวัติไม่สำเร็จ กรุณาสั่งลบอีกครั้งเพื่อบันทึก";
      return NextResponse.json({ ok: false, error, changed: true, deleted: true }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  };

  try {
    return await withGuardedAccount(userId, remove, { deletedToo: true });
  } catch (error) {
    console.error("Deleting an account stopped:", error);
    if (partly()) await record("ADMIN_USER_DELETE_STOPPED", progress);
    return stopped({ status: 500, error: DELETE_STOPPED }, { changed: true });
  }
}
