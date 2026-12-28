// Who sends whom what at the end of a trip (spec #154). Pure, in whole satang.
//
// A person's Net is what they paid on the trip's bills less the sum of their
// Shares. The Transfers bring every Net to zero across people, so somebody may
// send money to a person who did not pay for their meal: docs/adr/0005-a-trip-nets-the-debts-of-its-bills.md
import { absSatang, addSatang, capSatang, fromSatang, subtractSatang, toSatang } from "@/lib/money";

/** A bill as far as the trip counts it. The Owner paid all the Shares together. */
export type TripBillMoney = { id: string; title: string; ownerId: string; shares: Array<{ userId: string; amount: number }> };

export type PersonMoney = { userId: string; /** What they paid to shops. */ paid: number; /** The sum of their Shares. */ share: number; /** paid - share: more than 0 gets money back. */ net: number };

export type Transfer = { from: string; to: string; amount: number };

type Standing = { userId: string; satang: number };

const billSatang = (bill: TripBillMoney) => addSatang(...bill.shares.map((share) => toSatang(share.amount)));

/** Every person's money, for `people` in their order and then anyone else found on a bill. */
export function moneyOfPeople(bills: TripBillMoney[], people: string[]): PersonMoney[] {
  const all = [...new Set([...people, ...bills.flatMap((bill) => [bill.ownerId, ...bill.shares.map((share) => share.userId)])])];
  return all.map((userId) => {
    const paid = addSatang(...bills.filter((bill) => bill.ownerId === userId).map(billSatang));
    const share = addSatang(...bills.flatMap((bill) => bill.shares.filter((s) => s.userId === userId).map((s) => toSatang(s.amount))));
    return { userId, paid: fromSatang(paid), share: fromSatang(share), net: fromSatang(subtractSatang(paid, share)) };
  });
}

const signedSatang = (baht: number) => (baht < 0 ? subtractSatang(0, toSatang(absSatang(baht))) : toSatang(baht));

/** The largest first; the id decides a tie, so the order of the bills changes nothing. */
const byAmount = (a: Standing, b: Standing) => b.satang - a.satang || (a.userId < b.userId ? -1 : 1);

/**
 * The Transfers for these Nets. Two people whose sums are equal settle between
 * themselves; then the one who owes most sends to the one who gets most, until
 * nobody is left. Each step finishes at least one person and the last one two,
 * so there are fewer Transfers than people.
 */
export function transfersFor(nets: Array<{ userId: string; net: number }>): Transfer[] {
  const standing = nets.map(({ userId, net }) => ({ userId, satang: signedSatang(net) }));
  const owing = standing.filter((one) => one.satang < 0).map((one) => ({ ...one, satang: absSatang(one.satang) })).sort(byAmount);
  const getting = standing.filter((one) => one.satang > 0).sort(byAmount);
  const transfers: Transfer[] = [];

  const settle = (from: Standing, to: Standing) => {
    const satang = capSatang(from.satang, to.satang);
    transfers.push({ from: from.userId, to: to.userId, amount: fromSatang(satang) });
    from.satang = subtractSatang(from.satang, satang);
    to.satang = subtractSatang(to.satang, satang);
  };

  for (const from of owing) {
    const same = getting.find((to) => to.satang === from.satang);
    if (same) settle(from, same);
  }
  for (;;) {
    const from = owing.filter((one) => one.satang > 0).sort(byAmount)[0];
    const to = getting.filter((one) => one.satang > 0).sort(byAmount)[0];
    if (!from || !to) return transfers;
    settle(from, to);
  }
}

/** Where one person's Net comes from, bill by bill. Bills they are not part of are left out. */
export function linesOf(bills: TripBillMoney[], userId: string): Array<{ billId: string; title: string; paid: number; share: number }> {
  return bills
    .map((bill) => ({
      billId: bill.id,
      title: bill.title,
      paid: bill.ownerId === userId ? fromSatang(billSatang(bill)) : 0,
      share: fromSatang(addSatang(...bill.shares.filter((s) => s.userId === userId).map((s) => toSatang(s.amount)))),
    }))
    .filter((line) => line.paid > 0 || line.share > 0);
}
