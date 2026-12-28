// Reading a bill from GET /api/bills for the screens: who owns it, what the
// viewer owes on it, who has not paid yet.

import { isParticipantPaid } from "@/lib/billStatus";
import { addSatang, fromSatang, toSatang } from "@/lib/money";
import { shareMoney } from "@/lib/shareMoney";

export type ApiParticipant = {
  _id?: string;
  kind?: "user" | "guest" | "guest_placeholder";
  userId?: string | { _id?: string; name?: string; email?: string } | null;
  guestId?: string | null;
  name?: string;
  amount?: number;
  /** Missing on a row stored before it existed: read it through shareMoney. */
  paidAmount?: number;
  paymentStatus?: string;
  paidAt?: string | null;
};

export type ApiBill = {
  _id: string;
  title: string;
  totalPrice?: number;
  splitType?: string;
  billStatus?: string;
  stage?: string;
  createdAt?: string;
  /** On a trip: what is owed on it is part of the trip's Transfers. */
  tripId?: string | null;
  createdBy?: string | { _id?: string; name?: string; email?: string } | null;
  participants?: ApiParticipant[];
};

export function refId(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && "_id" in (value as object)) return String((value as { _id?: unknown })._id ?? "");
  return String(value);
}

export function ownerName(bill: ApiBill): string {
  const c = bill.createdBy;
  return c && typeof c === "object" ? (c.name ?? "") : "";
}

export function isPaid(p: ApiParticipant): boolean {
  return isParticipantPaid(p.paymentStatus);
}

export function participantName(p: ApiParticipant): string {
  const u = p.userId;
  if (u && typeof u === "object" && u.name) return u.name;
  return p.name ?? "";
}

export type BillForViewer = {
  bill: ApiBill;
  isOwner: boolean;
  /** The viewer's own row, when they are on the bill. */
  mine?: ApiParticipant;
  /** What the viewer still owes; 0 on their own bill. */
  myDue: number;
  /** Everyone but the owner who has not paid. */
  unpaid: ApiParticipant[];
  /** What those people still owe the owner. */
  owedToOwner: number;
};

export function viewBill(bill: ApiBill, viewerId: string): BillForViewer {
  const owner = refId(bill.createdBy);
  const rows = bill.participants ?? [];
  const mine = rows.find((p) => refId(p.userId) === viewerId);
  const unpaid = bill.tripId ? [] : rows.filter((p) => refId(p.userId) !== owner && !isPaid(p));
  const owedToOwner = fromSatang(addSatang(...unpaid.map((p) => toSatang(shareMoney(p).due))));
  const isOwner = owner === viewerId;
  const myDue = mine && !isOwner && !bill.tripId ? shareMoney(mine).due : 0;
  return { bill, isOwner, mine, myDue, unpaid, owedToOwner };
}
