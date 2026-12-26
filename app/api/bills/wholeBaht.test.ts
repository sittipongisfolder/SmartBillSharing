import { Writable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as promptpay from "promptpay-qr";

// #91: a bill whose Shares are whole baht, from the create form's own body to
// the slip that pays it. The session, the notices, SlipOK and Cloudinary are
// stood in for, as in payAgain.slip.test.ts; the routes and the database are real.
const { getServerSession, upload } = vi.hoisted(() => ({ getServerSession: vi.fn(), upload: vi.fn() }));
vi.mock("next-auth", () => ({ getServerSession }));
vi.mock("@/lib/authOptions", () => ({ authOptions: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/notify", () => ({
  notifyBillAddedYou: vi.fn(async () => undefined),
  notifyBillCreatedOwner: vi.fn(async () => undefined),
  notifyBillClosed: vi.fn(async () => undefined),
  notifyBillStatusChanged: vi.fn(async () => undefined),
  notifyGuestPaidToOwner: vi.fn(async () => undefined),
}));
vi.mock("@/lib/cloudinary", () => ({ cloudinary: { uploader: { upload_stream: upload } } }));

import SlipReference from "@/models/slipReference";
import { POST as createBill } from "@/app/api/bills/route";
import { GET as getBill } from "@/app/api/bills/[billId]/route";
import { PATCH as publishBill } from "@/app/api/bills/[billId]/publish/route";
import { POST as inviteGuest } from "@/app/api/bills/[billId]/invite/route";
import { POST as slipCheck } from "@/app/api/bills/[billId]/slip-check/route";
import { POST as saveDraft } from "@/app/api/bills/draft/route";
import { GET as guestBill } from "@/app/api/guest/access/[token]/bill/route";
import { POST as joinBill } from "@/app/api/guest/join/route";
import { buildDraftBody, buildPublishBody, computeBill, type SplitType } from "@/lib/createBill";
import { QUICK_CHARGES } from "@/lib/createBill/charges";
import { formProblems, formReducer, initialFormState, type FormAction, type FormState } from "@/lib/createBill/formState";
import { stateFromDraft, type SavedDraft } from "@/lib/createBill/reopenDraft";
import { shareMoney } from "@/lib/shareMoney";
import { type Stored, bills } from "@/test/chargeBills";
import { clearTestMongo, startTestMongo, stopTestMongo } from "@/test/mongo";
import * as t from "@/test/payAgain";

let slip = { ref: "", amount: 0 };
beforeAll(async () => {
  await startTestMongo();
  await SlipReference.init();
}, 180_000);
afterAll(stopTestMongo);
beforeEach(async () => {
  vi.clearAllMocks();
  await clearTestMongo();
  await t.seedPeople();
  getServerSession.mockResolvedValue(t.sessionOf(t.olive));
  vi.stubEnv("SLIPOK_BRANCH_ID", "branch");
  vi.stubEnv("SLIPOK_API_KEY", "key");
  vi.stubEnv("INVITE_TOKEN_SECRET", "secret");
  vi.stubGlobal("fetch", async (url: string) => {
    if (!String(url).startsWith("https://api.slipok.com/")) throw new Error(`unexpected network call to ${url}`);
    return Response.json({
      success: true,
      data: { success: true, message: "ok", transRef: slip.ref, transTimestamp: new Date().toISOString(), amount: slip.amount, receiver: { displayName: "Olive", proxy: { value: "081-xxx-5678" } } },
    });
  });
  upload.mockImplementation((opts: { public_id: string }, done: (e: undefined, r: object) => void) =>
    new Writable({
      write: (_chunk, _enc, next) => next(),
      final: (next) => {
        done(undefined, { secure_url: `https://res.cloudinary.com/demo/${opts.public_id}.jpg`, public_id: opts.public_id });
        next();
      },
    }));
});

const run = (start: FormState, ...actions: FormAction[]) => actions.reduce(formReducer, start);
const request = (method: string, body?: object) => new NextRequest("http://localhost/api/bills", { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const at = (id: unknown) => ({ params: Promise.resolve({ billId: String(id) }) });
type Answer = { error?: string; message?: string; bill: SavedDraft & Stored };
const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as Answer });

const WHOLE: FormAction = { type: "setWholeBaht", on: true };
const line = (kind: string, value: string): FormAction[] => [
  { type: "addCharge", id: kind, charge: QUICK_CHARGES.find((c) => c.kind === kind)! },
  { type: "typeCharge", id: kind, text: value },
];
/** The reference case: Olive 500.00, Ann 300.00, Bob 200.00, with its four lines. */
const reference = (splitType: SplitType) =>
  run(
    initialFormState(splitType, "o", "i1"),
    { type: "setOwner", userId: String(t.olive), name: "Olive" },
    { type: "setTitle", title: "Dinner" },
    { type: "addPerson", person: { localId: "a", kind: "user", userId: String(t.ann), name: "Ann" } },
    { type: "addPerson", person: { localId: "b", kind: "user", userId: String(t.bob), name: "Bob" } },
    { type: "updateItem", id: "i1", patch: { name: "Crab", price: "500" } },
    { type: "addItem", id: "i2" },
    { type: "updateItem", id: "i2", patch: { name: "Rice", price: "300" } },
    { type: "addItem", id: "i3" },
    { type: "updateItem", id: "i3", patch: { name: "Soup", price: "200" } },
    { type: "toggleAssign", itemId: "i1", localId: "o" },
    { type: "toggleAssign", itemId: "i2", localId: "a" },
    { type: "toggleAssign", itemId: "i3", localId: "b" },
    ...line("food_discount", "100"), ...line("service_charge", "10"), ...line("vat", "7"), ...line("fee", "40"),
  );

// The library the pay page draws its QR with; the page itself is checked in the browser.
const payload = (promptpay as unknown as { default: (target: string, options: { amount: number }) => string }).default;

/** The bill as this person's pay page reads it, and the amount its QR carries (PromptPay field 54). */
const dueOf = async (id: unknown, who: typeof t.ann) => {
  getServerSession.mockResolvedValueOnce(t.sessionOf(who));
  const { bill } = (await answer(await getBill(request("GET"), at(id)))).body;
  const mine = bill.participants.find((p) => String((p.userId as { _id?: string } | undefined)?._id ?? p.userId) === String(who))!;
  const { due } = shareMoney(mine as never);
  return { due, qr: /54\d\d([\d.]+)6304/.exec(payload("0812345678", { amount: due }))?.[1] };
};
const send = async (id: unknown, ref: string, amount: number, form: Record<string, string> = {}) => {
  slip = { ref, amount };
  if (!form.guestAccessToken) getServerSession.mockResolvedValueOnce(t.sessionOf(t.ann));
  return answer(await slipCheck(t.slipRequest(form), at(id)));
};
const rowOf = async (name: string) => (await bills())[0].participants.find((p: { name: string }) => p.name === name);

describe("a User pays a Share rounded to whole baht", () => {
  const open = async () => {
    const res = await answer(await createBill(request("POST", buildPublishBody(run(reference("personal"), WHOLE)))));
    expect(res.body.error).toBeUndefined();
    return res.body.bill._id;
  };

  it("331.00 and not 331.12: the QR asks for it, a satang less is refused with nothing counted, 331.00 pays it", async () => {
    const id = await open();
    expect(await dueOf(id, t.ann)).toEqual({ due: 331, qr: "331.00" });
    const short = await send(id, "A", 330.99);
    expect([short.status, short.body.message]).toEqual([expect.any(Number), expect.stringContaining("331.00")]);
    expect(short.status).not.toBe(200);
    expect(await rowOf("Ann")).toMatchObject({ amount: 331, paymentStatus: "unpaid" });
    expect((await rowOf("Ann")).paidAmount).toBeUndefined();
    expect((await send(id, "B", 331)).status).toBe(200);
    expect(await rowOf("Ann")).toMatchObject({ amount: 331, paidAmount: 331, paymentStatus: "paid", parts: { rounding: -0.12 } });
    expect((await dueOf(id, t.ann)).due).toBe(0);
  });

  it("with 100.00 counted already, 231.00 is left: the QR and the slip check agree", async () => {
    const id = await open();
    await t.db().collection("bills").updateOne({}, { $set: { "participants.1.paidAmount": 100 } });
    expect(await dueOf(id, t.ann)).toEqual({ due: 231, qr: "231.00" });
    expect((await send(id, "A", 230.99)).body.message).toContain("231.00");
    expect(await rowOf("Ann")).toMatchObject({ paidAmount: 100, paymentStatus: "unpaid" });
    expect((await send(id, "B", 231)).status).toBe(200);
    expect(await rowOf("Ann")).toMatchObject({ paidAmount: 331, paymentStatus: "paid" });
  });

  it("a Share rounded to 0.00 is stored as paid, the others as unpaid", async () => {
    const s = run(reference("personal"), ...["food_discount", "service_charge", "vat", "fee"].map((id): FormAction => ({ type: "removeCharge", id })), { type: "updateItem", id: "i2", patch: { price: "0.49" } }, WHOLE);
    expect((await answer(await createBill(request("POST", buildPublishBody(s))))).status).toBe(201);
    expect((await bills())[0].participants.map((p: Stored["participants"][0] & { paymentStatus: string }) => [p.name, p.amount, p.parts?.rounding, p.paymentStatus])).toEqual([
      ["Olive", 500.49, 0.49, "paid"], ["Ann", 0, -0.49, "paid"], ["Bob", 200, 0, "unpaid"],
    ]);
  });
});

describe("an equal draft with whole baht and a Guest who joins later", () => {
  const WITH_LINES = { form: () => reference("equal"), shares: [367.3, 366, 366] };
  // 1,000.00 over three.
  const WITHOUT = { form: () => run(reference("equal"), ...["food_discount", "service_charge", "vat", "fee"].map((id): FormAction => ({ type: "removeCharge", id }))), shares: [334, 333, 333] };

  it.each([["with lines", WITH_LINES], ["without a line", WITHOUT]])("%s: the option stays, the Shares are rounded again, and the Guest pays what the QR says", async (_name, { form, shares }) => {
    const s = run(form(), { type: "removePerson", localId: "b" }, { type: "addGuest", localId: "g" }, WHOLE);
    expect(formProblems(s)).toEqual([]);
    const { bill } = (await answer(await saveDraft(request("POST", buildDraftBody(s))))).body;
    // Shares written before the Guest: for two people, so the join has something to put right.
    await t.db().collection("bills").updateOne({}, { $set: { "participants.0.amount": 1, "participants.1.amount": 2, "participants.2.amount": 3 }, $unset: { "participants.1.parts": 1 } });
    const slot = bill.participants.find((p) => p.kind === "guest_placeholder") as unknown as { _id: string };
    const invite = (await (await inviteGuest(request("POST", { participantId: slot._id, maxUses: 1 }), at(bill._id))).json()) as { invitePath: string };
    const data = new FormData();
    data.set("token", invite.invitePath.split("/").pop()!);
    data.set("displayName", "Somchai");
    const joined = await joinBill(new Request("http://localhost/api/guest/join", { method: "POST", body: data }));
    expect(joined.status).toBe(303);

    const [stored] = (await bills()) as unknown as Stored[];
    expect(stored.wholeBaht).toBe(true);
    expect(stored.participants.map((p) => p.amount)).toEqual(shares);
    for (const p of stored.participants) expect(Math.round((p.parts!.items + p.parts!.lines.reduce((n, a) => n + a, 0) + p.parts!.rounding!) * 100)).toBe(Math.round(p.amount * 100));

    const { bill: draft } = (await answer(await getBill(request("GET"), at(bill._id)))).body;
    let n = 0;
    const again = stateFromDraft(draft, () => `new${n++}`);
    expect([again.wholeBaht, computeBill(again).rows.map((r) => r.amount)]).toEqual([true, shares]);
    expect((await answer(await publishBill(request("PATCH", buildPublishBody(again)), at(bill._id)))).body.error).toBeUndefined();

    const token = new URL(joined.headers.get("location")!).pathname.split("/")[3];
    const seen = (await (await guestBill(new NextRequest("http://localhost/"), { params: Promise.resolve({ token }) } as never)).json()) as { guest: { amount: number; parts: { rounding: number } } };
    expect([seen.guest.amount, shareMoney(seen.guest as never).due]).toEqual([shares[2], shares[2]]);
    expect((await send(bill._id, "A", shares[2] - 0.01, { guestAccessToken: token })).body.message).toContain(`${shares[2]}.00`);
    expect((await rowOf("Somchai")).paymentStatus).toBe("unpaid");
    expect((await send(bill._id, "B", shares[2], { guestAccessToken: token })).status).toBe(200);
    expect((await rowOf("Somchai")).paymentStatus).toBe("paid");
  });
});
