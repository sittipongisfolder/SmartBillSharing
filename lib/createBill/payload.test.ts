import { describe, expect, it } from "vitest";
import { checkShares } from "@/lib/billParticipants";
import { buildDraftBody, buildPublishBody } from "./payload";
import { bill, four, item, mockItems, nok, ploy } from "./testData";
import type { BillInput, PercentEntry } from "./types";

// What goes over the wire is JSON: undefined keys are dropped there.
const wire = (body: unknown) => JSON.parse(JSON.stringify(body));

const amountsOf = (body: { participants: Array<{ amount: number }> }) => body.participants.map((p) => p.amount);

const pct = (percent: number): PercentEntry => ({ mode: "percent", percent, amount: "" });

describe("by-item payload equals today's items[] shape (the former by-item page)", () => {
  const input = bill({
    splitType: "personal",
    items: mockItems([]),
    typedTotal: 599.5,
    description: "ร้านส้มตำ",
  });

  // Written out from what the former by-item page sent for the same form.
  const todaysItems = [
    {
      items: "[นก] ข้าวผัด",
      qty: 2,
      unit_price: 80,
      price: 160,
      line_total: 160,
      ownerId: "l-nok",
      sharedWith: [],
      splitMode: "single",
      assignedParticipantKeys: ["user:u-nok"],
    },
    {
      items: "[Shared:พลอย,นก,มิ้นท์+1] ต้มยำ",
      qty: 4,
      unit_price: 55,
      price: 220,
      line_total: 220,
      ownerId: "__shared__",
      sharedWith: ["l-ploy", "l-nok", "l-mint", "l-beam"],
      splitMode: "shared",
      assignedParticipantKeys: ["user:u-ploy", "user:u-nok", "placeholder:มิ้นท์", "guest:g-beam"],
    },
    {
      items: "[Shared:พลอย,บีม] ส้มตำ",
      qty: 1,
      unit_price: 105,
      price: 105,
      line_total: 105,
      ownerId: "__shared__",
      sharedWith: ["l-ploy", "l-beam"],
      splitMode: "shared",
      assignedParticipantKeys: ["user:u-ploy", "guest:g-beam"],
    },
    {
      items: "ปลาทอด",
      qty: 1,
      unit_price: 60,
      price: 60,
      line_total: 60,
      ownerId: "",
      sharedWith: [],
      splitMode: "equal",
      assignedParticipantKeys: [],
    },
  ];

  it("matches field for field, in the publish body", () => {
    expect(wire(buildPublishBody(input)).items).toEqual(todaysItems);
  });

  it("and in the draft body (today's by-item draft left the assignments out)", () => {
    expect(wire(buildDraftBody(input)).items).toEqual(todaysItems);
  });

  it("sends participants without a percent, the total, split type and description", () => {
    const body = wire(buildPublishBody(input));
    expect(body.splitType).toBe("personal");
    expect(body.totalPrice).toBe(599.5);
    expect(body.description).toBe("ร้านส้มตำ");
    expect(body.participants).toEqual([
      { kind: "user", userId: "u-ploy", name: "พลอย", amount: 184.25, parts: { items: 167.5, lines: [16.75] } },
      { kind: "user", userId: "u-nok", name: "นก", amount: 236.5, parts: { items: 215, lines: [21.5] } },
      { kind: "guest_placeholder", name: "มิ้นท์", amount: 60.5, parts: { items: 55, lines: [5.5] } },
      { kind: "guest", guestId: "g-beam", name: "บีม", amount: 118.25, parts: { items: 107.5, lines: [10.75] } },
    ]);
  });

  it("an item picked only for people no longer on the bill is the owner's, sent as unassigned", () => {
    const odd = bill({
      splitType: "personal",
      participants: [ploy, nok],
      items: [item("i1", "a", "1", "10", ["l-gone"]), item("i2", "b", "1", "10", ["l-gone", "l-gone2"])],
    });
    const items = wire(buildPublishBody(odd)).items;
    for (const row of items) {
      expect(row.splitMode).toBe("equal");
      expect(row.ownerId).toBe("");
      expect(row.sharedWith).toEqual([]);
      expect(row.assignedParticipantKeys).toEqual([]);
    }
    expect(items[0].items).toBe("a");
  });

  it("a removed person is dropped from a shared pick: one person left is a single item, like the shares", () => {
    const odd = bill({
      splitType: "personal",
      participants: [ploy, nok],
      items: [item("i1", "a", "1", "10", ["l-nok", "l-gone"])],
    });
    const row = wire(buildPublishBody(odd)).items[0];
    expect(row.splitMode).toBe("single");
    expect(row.ownerId).toBe("l-nok");
    expect(row.sharedWith).toEqual([]);
    expect(row.items).toBe("[นก] a");
    expect(row.assignedParticipantKeys).toEqual(["user:u-nok"]);
  });
});

describe("equal and percent items are plain", () => {
  it("has no tag or assignment fields", () => {
    const items = wire(buildPublishBody(bill({ items: [item("i1", " ข้าว ", "2", "30")] }))).items;
    expect(items).toEqual([{ items: "ข้าว", qty: 2, unit_price: 30, price: 60, line_total: 60 }]);
  });

  it("leaves out a row with no name", () => {
    const items = wire(buildPublishBody(bill({ items: [item("i1", "", "1", "30"), item("i2", "x", "1", "5")] }))).items;
    expect(items).toHaveLength(1);
  });
});

describe("the server's share check accepts each payload built from the reference cases", () => {
  const cases: Array<[string, BillInput, number[]]> = [
    ["equal 599.50 over four", bill({}), [149.88, 149.88, 149.87, 149.87]],
    [
      "percent 40/30/20/10",
      bill({
        splitType: "percentage",
        percent: { "l-ploy": pct(40), "l-nok": pct(30), "l-mint": pct(20), "l-beam": pct(10) },
      }),
      [239.8, 179.85, 119.9, 59.95],
    ],
    [
      "by item, all assigned",
      bill({ splitType: "personal", items: mockItems(["l-mint"]), typedTotal: 599.5 }),
      [118.25, 236.5, 126.5, 118.25],
    ],
    [
      "by item, 60.00 dish unassigned",
      bill({ splitType: "personal", items: mockItems([]), typedTotal: 599.5 }),
      [184.25, 236.5, 60.5, 118.25],
    ],
  ];

  for (const [name, input, expected] of cases) {
    it(name, () => {
      for (const body of [buildPublishBody(input), buildDraftBody(input)]) {
        expect(amountsOf(body)).toEqual(expected);
        expect(body.totalPrice).toBe(599.5);
        expect(checkShares(amountsOf(body), body.totalPrice)).toEqual({ ok: true });
      }
    });
  }

  it("percent rows that miss by a satang are put right in the payload", () => {
    const input = bill({
      splitType: "percentage",
      participants: [ploy, nok, four[2]],
      typedTotal: 100,
      percent: { "l-ploy": pct(33.31), "l-nok": pct(33.33), "l-mint": pct(33.33) },
    });
    const body = buildPublishBody(input);
    expect(amountsOf(body)).toEqual([33.31, 33.33, 33.36]);
    expect(checkShares(amountsOf(body), body.totalPrice)).toEqual({ ok: true });
  });
});

describe("percent payload", () => {
  it("sends each row's percent beside its amount", () => {
    const body = wire(
      buildPublishBody(
        bill({
          splitType: "percentage",
          participants: [ploy, nok],
          typedTotal: 599.5,
          percent: { "l-ploy": pct(40), "l-nok": pct(60) },
        }),
      ),
    );
    expect(body.participants).toEqual([
      { kind: "user", userId: "u-ploy", name: "พลอย", amount: 239.8, percent: 40 },
      { kind: "user", userId: "u-nok", name: "นก", amount: 359.7, percent: 60 },
    ]);
  });
});

describe("publish and draft bodies", () => {
  const input = bill({
    participants: [
      { ...ploy, participantId: "p1" },
      { ...nok, participantId: "p2" },
    ],
    typedTotal: 100,
    receiptImageUrl: "https://img/r.jpg",
    receiptImagePublicId: "r1",
    title: "  Lunch  ",
  });

  it("publish repeats the people as participant and participants, with the receipt", () => {
    const body = wire(buildPublishBody(input));
    expect(body.participant).toEqual(body.participants);
    expect(body.participants[0]).toEqual({ participantId: "p1", kind: "user", userId: "u-ploy", name: "พลอย", amount: 50, parts: { items: 299.75, lines: [-249.75] } });
    expect(body.receiptImageUrl).toBe("https://img/r.jpg");
    expect(body.receiptImagePublicId).toBe("r1");
    expect(body.title).toBe("Lunch");
  });

  it("the draft body has the people once and the receipt", () => {
    const body = wire(buildDraftBody(input));
    expect("participant" in body).toBe(false);
    expect(body.participants).toHaveLength(2);
    expect(body.receiptImageUrl).toBe("https://img/r.jpg");
  });

  it("no receipt, no receipt keys", () => {
    const body = buildPublishBody({ ...input, receiptImageUrl: undefined, receiptImagePublicId: undefined });
    expect("receiptImageUrl" in body).toBe(false);
    expect("receiptImagePublicId" in body).toBe(false);
  });

  it("a typed total survives in the payload; without one the items sum is sent", () => {
    expect(buildPublishBody(input).totalPrice).toBe(100);
    expect(buildPublishBody({ ...input, typedTotal: null }).totalPrice).toBe(599.5);
  });

  it("leaves out a row that is not a person yet", () => {
    const blank = { localId: "l-x", kind: "user" as const, name: "" };
    expect(buildPublishBody({ ...input, participants: [ploy, nok, blank] }).participants).toHaveLength(2);
  });
});
