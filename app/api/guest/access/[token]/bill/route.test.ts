import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import { byPercent } from "@/test/chargeBills";
import * as t from "@/test/payAgain";
import { GET as getGuestBill } from "@/app/api/guest/access/[token]/bill/route";

beforeAll(startTestMongo, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  await clearTestMongo();
  await t.seedPeople();
});

// #92: the Guest's bill request, which feeds the Guest's pay page.
describe("the Guest's bill request", () => {
  const ask = async () => {
    const res = await getGuestBill(new NextRequest("http://localhost/api/guest/access/x/bill"), { params: Promise.resolve({ token: t.GUEST_TOKEN }) });
    return { status: res.status, body: await res.json() };
  };
  const [{ parts: olives }, { parts: anns }, { parts: guests }] = byPercent().participants;
  const people = (guestParts?: object) => [
    t.row.olive({ amount: 549.65, parts: olives }),
    t.row.ann({ amount: 329.79, parts: anns }),
    t.row.guest({ amount: 219.86, parts: guestParts }),
  ];
  const chargeLines = byPercent().chargeLines;

  it("gives the bill's lines and the Guest's own parts; everyone else is one amount", async () => {
    await t.storeBill(people(guests), { chargeLines, totalPrice: 1099.3 });
    const { status, body } = await ask();
    expect(status).toBe(200);
    expect(body.bill.chargeLines).toEqual(chargeLines);
    expect(body.guest).toMatchObject({ amount: 219.86, parts: guests });
    expect(body.bill.participants.map((p: { amount: number }) => p.amount)).toEqual([549.65, 329.79, 219.86]);
    expect(JSON.stringify(body).split('"parts"')).toHaveLength(2);
  });

  it("gives no parts when the Guest has none stored, though others do", async () => {
    await t.storeBill(people(), { chargeLines, totalPrice: 1099.3 });
    expect(JSON.stringify((await ask()).body)).not.toContain('"parts"');
  });

  it("has neither field for a bill without lines", async () => {
    await t.storeBill([t.row.olive(), t.row.guest()]);
    const { status, body } = await ask();
    expect([status, "chargeLines" in body.bill, "parts" in body.guest]).toEqual([200, false, false]);
  });
});
