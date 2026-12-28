import mongoose, { Schema, Document, Model } from "mongoose";

// The audit trail: who did what to which record, when and from where. No route
// edits or deletes a row. The one edit is the erasure of a person's data
// (lib/eraseAccount.ts), which blanks their personal fields and keeps the row.
// MongoDB removes a row a year after it was written (TTL index below), so the
// collection stays bounded.

export const AUDIT_ACTIONS = [
  // accounts
  "USER_REGISTERED",
  "EMAIL_VERIFIED",
  "LOGIN",
  "LOGIN_FAILED",
  "LOGIN_BLOCKED",
  "PASSWORD_CHANGED",
  "PASSWORD_RESET_REQUESTED",
  "PASSWORD_RESET",
  "PROFILE_UPDATED",
  "LINE_LINKED",
  "LINE_UNLINKED",
  "SESSIONS_REVOKED",
  // bills
  "BILL_CREATED",
  "BILL_PUBLISHED",
  "BILL_UPDATED",
  "BILL_DELETED",
  "PAYMENT_MARKED_PAID",
  "PAYMENT_MARKED_UNPAID",
  "PAYMENT_REMINDED",
  "SLIP_VERIFIED",
  "SLIP_REJECTED",
  "GUEST_JOINED",
  // trips
  "TRIP_CREATED",
  "TRIP_DELETED",
  "TRIP_SUMMED",
  "TRIP_REOPENED",
  "TRIP_TRANSFER_PAID",
  "TRIP_TRANSFER_UNPAID",
  // administration
  "ADMIN_BILL_UPDATED",
  "ADMIN_BILL_DELETED",
  "ADMIN_TRANSFER_CONFIRMED",
  "ADMIN_ROLE_CHANGED",
  "ADMIN_USER_SUSPENDED",
  "ADMIN_USER_RESTORED",
  "ADMIN_SESSIONS_REVOKED",
  "ADMIN_RESET_LINK_SENT",
  "ADMIN_AUDIT_EXPORTED",
  "ADMIN_USER_EXPORTED",
  "ADMIN_USER_DELETED",
  "ADMIN_USER_DELETE_STOPPED",
  // older rows
  "SLIP_UPLOADED",
  "BILL_CLOSED",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditTargetType = "bill" | "trip" | "user" | "system";

export interface IAuditLog extends Document {
  /** A user id, "guest:<id>" or "system". */
  actorId: string;
  actorEmail: string | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string | null;
  ip: string | null;
  userAgent: string | null;
  meta: Record<string, unknown>;
  createdAt: Date;
}

/** How long a row is kept. */
export const AUDIT_RETENTION_DAYS = 365;

const auditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: String, required: true, index: true },
    actorEmail: { type: String, default: null, index: true },
    action: { type: String, required: true, index: true },
    targetType: { type: String, required: true, index: true },
    targetId: { type: String, default: null, index: true },
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: AUDIT_RETENTION_DAYS * 24 * 60 * 60 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });

const AuditLog: Model<IAuditLog> =
  mongoose.models.AuditLog || mongoose.model<IAuditLog>("AuditLog", auditLogSchema);

export default AuditLog;
