import type { AuditAction } from "@/models/auditLog";

/** What each audit action means, in the words the admin pages show. */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  USER_REGISTERED: "สมัครสมาชิก",
  EMAIL_VERIFIED: "ยืนยันอีเมล",
  LOGIN: "เข้าสู่ระบบ",
  LOGIN_FAILED: "เข้าสู่ระบบไม่สำเร็จ",
  LOGIN_BLOCKED: "ถูกปฏิเสธการเข้าสู่ระบบ",
  PASSWORD_CHANGED: "เปลี่ยนรหัสผ่าน",
  PASSWORD_RESET_REQUESTED: "ขอลิงก์ตั้งรหัสผ่านใหม่",
  PASSWORD_RESET: "ตั้งรหัสผ่านใหม่จากลิงก์",
  PROFILE_UPDATED: "แก้ข้อมูลบัญชี",
  LINE_LINKED: "เชื่อม LINE",
  LINE_UNLINKED: "เลิกเชื่อม LINE",
  SESSIONS_REVOKED: "ออกจากระบบทุกอุปกรณ์",
  BILL_CREATED: "สร้างบิล",
  BILL_PUBLISHED: "เปิดบิล",
  BILL_UPDATED: "แก้บิล",
  BILL_DELETED: "ลบบิล",
  PAYMENT_MARKED_PAID: "บันทึกว่าจ่ายแล้ว",
  PAYMENT_MARKED_UNPAID: "เปลี่ยนเป็นยังไม่จ่าย",
  PAYMENT_REMINDED: "ทวงเงิน",
  SLIP_VERIFIED: "สลิปผ่านการตรวจ",
  SLIP_REJECTED: "สลิปไม่ผ่านการตรวจ",
  GUEST_JOINED: "Guest เข้าร่วมบิล",
  TRIP_CREATED: "สร้างทริป",
  TRIP_DELETED: "ลบทริป",
  TRIP_SUMMED: "สรุปทริป",
  TRIP_REOPENED: "เปิดทริปกลับมาแก้",
  TRIP_TRANSFER_PAID: "ยืนยันการโอนของทริป",
  TRIP_TRANSFER_UNPAID: "เปลี่ยนการโอนของทริปเป็นยังไม่โอน",
  ADMIN_BILL_UPDATED: "ผู้ดูแลแก้บิล",
  ADMIN_BILL_DELETED: "ผู้ดูแลลบบิล",
  ADMIN_TRANSFER_CONFIRMED: "ผู้ดูแลยืนยันการโอนของทริป",
  ADMIN_ROLE_CHANGED: "ผู้ดูแลเปลี่ยนสิทธิ์",
  ADMIN_USER_SUSPENDED: "ผู้ดูแลระงับบัญชี",
  ADMIN_USER_RESTORED: "ผู้ดูแลคืนสิทธิ์บัญชี",
  ADMIN_SESSIONS_REVOKED: "ผู้ดูแลบังคับออกจากระบบ",
  ADMIN_RESET_LINK_SENT: "ผู้ดูแลส่งลิงก์ตั้งรหัสผ่าน",
  ADMIN_AUDIT_EXPORTED: "ผู้ดูแลดาวน์โหลดบันทึก",
  ADMIN_USER_EXPORTED: "ผู้ดูแลดาวน์โหลดข้อมูลผู้ใช้",
  ADMIN_USER_DELETED: "ผู้ดูแลลบบัญชี",
  ADMIN_USER_DELETE_STOPPED: "ผู้ดูแลลบบัญชีไม่เสร็จ",
  SLIP_UPLOADED: "อัปโหลดสลิป",
  BILL_CLOSED: "บิลจ่ายครบ",
};

/** The groups the activity page filters by. */
export const AUDIT_GROUPS: Array<{ key: string; label: string; actions: AuditAction[] }> = [
  {
    key: "security",
    label: "ความปลอดภัย",
    actions: [
      "LOGIN_FAILED",
      "LOGIN_BLOCKED",
      "PASSWORD_CHANGED",
      "PASSWORD_RESET_REQUESTED",
      "PASSWORD_RESET",
      "SESSIONS_REVOKED",
    ],
  },
  {
    key: "account",
    label: "บัญชี",
    actions: ["USER_REGISTERED", "EMAIL_VERIFIED", "LOGIN", "PROFILE_UPDATED", "LINE_LINKED", "LINE_UNLINKED"],
  },
  {
    key: "bill",
    label: "บิล",
    actions: ["BILL_CREATED", "BILL_PUBLISHED", "BILL_UPDATED", "BILL_DELETED", "GUEST_JOINED", "TRIP_CREATED", "TRIP_DELETED", "TRIP_SUMMED", "TRIP_REOPENED"],
  },
  {
    key: "money",
    label: "การจ่ายเงิน",
    actions: ["PAYMENT_MARKED_PAID", "PAYMENT_MARKED_UNPAID", "PAYMENT_REMINDED", "SLIP_VERIFIED", "SLIP_REJECTED", "TRIP_TRANSFER_PAID", "TRIP_TRANSFER_UNPAID"],
  },
  {
    key: "admin",
    label: "การกระทำของผู้ดูแล",
    actions: [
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
    ],
  },
];

export function auditActionLabel(action: string): string {
  return (AUDIT_ACTION_LABELS as Record<string, string>)[action] ?? action;
}

const AUDIT_REASON_LABELS: Record<string, string> = {
  "wrong password": "รหัสผ่านผิด",
  "no account": "ไม่มีบัญชีนี้",
  suspended: "บัญชีถูกระงับ",
  "too many tries": "ลองเข้าสู่ระบบบ่อยเกินไป",
};

/** A recorded reason in Thai; a reason not listed is shown as stored. */
export function auditReasonLabel(reason: string): string {
  return AUDIT_REASON_LABELS[reason] ?? reason;
}

/** Actions an admin should look at: shown in a warning colour. */
export const AUDIT_ATTENTION = new Set<string>([
  "LOGIN_FAILED",
  "LOGIN_BLOCKED",
  "SLIP_REJECTED",
  "ADMIN_USER_SUSPENDED",
  "ADMIN_USER_DELETED",
  "ADMIN_USER_DELETE_STOPPED",
  "ADMIN_BILL_DELETED",
  "ADMIN_TRANSFER_CONFIRMED",
  "ADMIN_ROLE_CHANGED",
  "ADMIN_SESSIONS_REVOKED",
]);
