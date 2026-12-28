// "ตาใครจ่าย" (#178): whose turn it is to pay, from the bills a group already has.
// A suggestion on the result of a spin; it changes nothing on any bill.

/** An opened bill: who paid for it (its Owner) and the accounts on it. */
export type GroupBill = { ownerId: string; userIds: string[]; at: number };

export type Turn = {
  /** The people it could be, usually one; several when they are level in every way. */
  turn: string[];
  /** Everyone of the group, in the order given: how often they paid, and when last. */
  people: Array<{ userId: string; paid: number; lastAt: string | null }>;
  /** How many bills this was counted from. */
  bills: number;
};

/**
 * Among `group`, the person who was Owner of the fewest bills whose accounts are
 * exactly this group; level on that, the one whose last such bill is oldest
 * (never is the oldest). Null without such a bill: there is nothing to go by.
 */
export function whoseTurn(group: string[], bills: GroupBill[]): Turn | null {
  const people = [...new Set(group)];
  if (people.length < 2) return null;
  const same = (ids: string[]) => {
    const on = new Set(ids);
    return on.size === people.length && people.every((id) => on.has(id));
  };
  const counted = bills.filter((bill) => same(bill.userIds) && people.includes(bill.ownerId));
  if (counted.length === 0) return null;

  const rows = people.map((userId) => {
    const own = counted.filter((bill) => bill.ownerId === userId);
    return { userId, paid: own.length, last: own.length > 0 ? Math.max(...own.map((bill) => bill.at)) : -Infinity };
  });
  const fewest = Math.min(...rows.map((row) => row.paid));
  const level = rows.filter((row) => row.paid === fewest);
  const oldest = Math.min(...level.map((row) => row.last));
  return {
    turn: level.filter((row) => row.last === oldest).map((row) => row.userId),
    people: rows.map(({ userId, paid, last }) => ({ userId, paid, lastAt: Number.isFinite(last) ? new Date(last).toISOString() : null })),
    bills: counted.length,
  };
}
