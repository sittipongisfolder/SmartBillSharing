// Who may see what on a bill. The bill owner sees every participant's slip;
// a participant sees only their own (the history page says the same to users).

/** The id of a value that may be a string, an ObjectId or a populated document. */
export function idOf(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const inner = (value as { _id?: unknown })._id;
    if (inner !== undefined && inner !== null && inner !== value) return idOf(inner);
    const text = String(value);
    return text === "[object Object]" ? "" : text;
  }
  return "";
}

type BillLike = {
  createdBy?: unknown;
  participants?: Array<{ userId?: unknown }>;
};

export function isBillOwner(bill: BillLike, viewerId: string): boolean {
  return !!viewerId && idOf(bill.createdBy) === viewerId;
}

export function isBillParticipant(bill: BillLike, viewerId: string): boolean {
  if (!viewerId) return false;
  return (bill.participants ?? []).some((p) => idOf(p.userId) === viewerId);
}

/** The people of a bill without the parts of anyone's Share: an Admin sees each Share as one amount. */
export function withoutParts<P extends object>(participants: P[] | undefined): P[] {
  return (participants ?? []).map((p) => ({ ...p, parts: undefined }));
}

/** Removes every other participant's slip and the parts of their Share unless the viewer owns the bill. */
export function redactForViewer<
  P extends { userId?: unknown; slipInfo?: unknown; parts?: unknown },
  B extends { createdBy?: unknown; participants?: P[] },
>(bill: B, viewerId: string): B {
  if (isBillOwner(bill, viewerId)) return bill;
  return {
    ...bill,
    participants: (bill.participants ?? []).map((p) =>
      viewerId && idOf(p.userId) === viewerId ? p : { ...p, slipInfo: undefined, parts: undefined },
    ),
  };
}
