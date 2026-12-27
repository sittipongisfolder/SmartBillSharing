// Who a User can find, add, befriend or notify: any account but an Admin's
// (docs/adr/0001) and a deleted one (docs/adr/0002). A missing role is a User,
// and null also matches rows stored before `deletedAt` existed.

/** For a query on accounts. */
export const FINDABLE = { role: { $ne: "admin" as const }, deletedAt: null };

/** The fields isFindable reads. */
export const FINDABLE_FIELDS = "role deletedAt";

/** The same rule for an account that was read. An id with no account is not refused here. */
export const isFindable = (account: { role?: string; deletedAt?: Date | null } | null): boolean =>
  account?.role !== "admin" && !account?.deletedAt;
