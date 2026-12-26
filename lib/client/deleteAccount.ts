// The rules of the "delete account" dialog (components/admin/DeleteAccountDialog.tsx),
// apart from the screen so that they can be tested. What each refusal means is
// decided by DELETE in app/api/admin/users/[userId]/route.ts.

import { ApiError, errorText } from "@/lib/client/api";

export type DeleteRefusal = {
  /** The server's own words, as they are; "" when the result is unknown. */
  text: string;
  bills: Array<{ id: string; title: string }>;
  /** Whether sending the same request again can help. */
  retry: boolean;
  /** The plain "already deleted": the server has nothing left to finish. */
  nothingLeft: boolean;
  /** No answer of the route's own came: it may still run, or be done. */
  unknown: boolean;
  /** The server says that the account itself is gone. */
  deleted: boolean;
};

const UNKNOWN = "ไม่ทราบผลการลบ การลบอาจยังทำอยู่หรือเสร็จแล้ว กรุณาตรวจบัญชีนี้ก่อน แล้วค่อยสั่งลบอีกครั้ง";
const UNKNOWN_GONE = "บัญชีถูกลบแล้ว แต่ไม่ทราบว่าบันทึกประวัติแล้วหรือยัง กรุณาสั่งลบอีกครั้งเพื่อให้แน่ใจ";
const LAST_CHANCE = "ถ้าปิดกล่องนี้ จะสั่งอีกครั้งไม่ได้ และการลบนี้อาจไม่ถูกบันทึกในประวัติ";

/** Not signed in, no longer an Admin, or no such account. */
const FINAL = [401, 403, 404];

function billsIn(value: unknown): DeleteRefusal["bills"] {
  if (!Array.isArray(value)) return [];
  return (value as Array<{ id?: unknown; title?: unknown } | null>).flatMap((bill) =>
    typeof bill?.id === "string" ? [{ id: bill.id, title: (typeof bill.title === "string" && bill.title.trim()) || "(ไม่มีชื่อ)" }] : [],
  );
}

/** Throws unless the route itself said that the account is deleted: any other 200 is an unknown result. */
export function mustBeDone(answer: unknown): void {
  if ((answer as { ok?: unknown } | null)?.ok !== true) throw new ApiError(UNKNOWN, 200, answer);
}

export function refusalOf(error: unknown): DeleteRefusal {
  const { status, body } = error instanceof ApiError ? error : { status: 0, body: null };
  const answer = (body ?? {}) as { ok?: unknown; error?: unknown; bills?: unknown; changed?: unknown; deleted?: unknown };
  const fromRoute = answer.ok === false && typeof answer.error === "string";
  const unknown = !fromRoute && (status < 300 || status >= 500);
  return {
    text: unknown ? "" : errorText(error),
    bills: billsIn(answer.bills),
    retry: !FINAL.includes(status),
    // A deletion that stopped half way always says whether it changed something.
    nothingLeft: status === 409 && answer.changed === undefined,
    unknown,
    deleted: answer.deleted === true,
  };
}

/** The refusal in one line, for an Admin who has left the page. */
export function refusalLine({ text, bills, unknown, deleted }: DeleteRefusal, name: string): string {
  // The page of a deleted account has no button to order it again.
  if (deleted) return `ลบบัญชี ${name} แล้ว แต่ขั้นตอนสุดท้ายไม่เสร็จ การลบนี้อาจไม่ถูกบันทึกในประวัติ`;
  const more = bills.length > 3 ? ` และอีก ${bills.length - 3} บิล` : "";
  const titles = bills.length > 0 ? ` (${bills.slice(0, 3).map((b) => b.title).join(", ")}${more})` : "";
  return `ลบบัญชี ${name}: ${unknown ? UNKNOWN : text}${titles}`;
}

export function deleteView({
  typed,
  email,
  running,
  deleted,
  refusal,
}: {
  typed: string;
  /** The account's address, as it was before a deletion replaced it. */
  email: string;
  running: boolean;
  /** The account is gone; there can still be an audit row to write. */
  deleted: boolean;
  refusal: DeleteRefusal | null;
}) {
  // Exactly as stored, as the server compares it: capitals and spaces count.
  const matches = email !== "" && typed === email;
  const gone = deleted || refusal?.deleted === true;
  const unfinished = refusal !== null && !refusal.nothingLeft;
  return {
    gone,
    canSend: matches && !running && (!gone || unfinished) && (refusal?.retry ?? true),
    mismatch: typed !== "" && !matches,
    /** What the box says. Never that the deletion failed once the account is gone. */
    text: refusal?.unknown ? (gone ? UNKNOWN_GONE : UNKNOWN) : (refusal?.text ?? ""),
    /** The page of a deleted account has no button to open the dialog again. */
    warning: gone && unfinished ? LAST_CHANCE : "",
    // "Cancel" would promise too much once a request has been sent.
    closeText: running || refusal || gone ? "ปิด" : "ยกเลิก",
  };
}
