import { describe, expect, it } from "vitest";
import captured from "./fixtures/byItemPost.captured.json";
import { buildPublishBody } from "./payload";
import { item } from "./testData";
import type { BillInput, Participant } from "./types";

// Ticket #49 AC5. The fixture is the real POST body the former by-item page
// (removed in ticket 56) sent to /api/bills on 7 Dec 2026, from a local dev server and
// the local database: one item for one person, one shared by all three, one
// nobody was picked for, and a typed total of 341 over an items sum of 310.
// The form state below is what was typed; only the picked people are the ids the
// page had generated for them.
const OWNER = "ecaa9483-e58b-4e6e-82c6-8461d048625e";
const G1 = "ff0d51a3-f788-477c-a6fd-c9f2e28f611d";
const G2 = "74d8963a-066c-4060-b0ca-1f7fad38f2b2";

const people: Participant[] = [
  { localId: OWNER, kind: "user", userId: "6b0e9e1371d3760999949274", name: "test-owner" },
  { localId: G1, kind: "guest_placeholder", name: "Guest 1" },
  { localId: G2, kind: "guest_placeholder", name: "Guest 2" },
];

const input: BillInput = {
  splitType: "personal",
  title: "ร้านส้มตำ",
  description: "",
  items: [
    item("i1", "ข้าวผัด", "2", "80", [OWNER]),
    item("i2", "ต้มยำ", "3", "30", [OWNER, G1, G2]),
    item("i3", "ปลาทอด", "1", "60", []),
  ],
  participants: people,
  typedTotal: 341,
  percent: {},
  ownerKey: OWNER,
};

// What goes over the wire is JSON: undefined keys are dropped there.
const wire = (body: unknown) => JSON.parse(JSON.stringify(body));

describe("the by-item publish body equals the body the current page sent", () => {
  const body = wire(buildPublishBody(input));
  const withoutAmounts = (list: Array<Record<string, unknown>>) => list.map((p) => ({ ...p, amount: undefined }));
  const withoutLists = (b: Record<string, unknown>) => ({ ...b, items: undefined, participants: undefined, participant: undefined });

  it("items[] field for field (tags, splitMode, assignedParticipantKeys)", () => {
    expect(body.items).toEqual(captured.items);
  });

  it("every other key: title, total, split type, description, who is on the bill", () => {
    // Since #89 a typed total is an adjustment line with everyone's parts: 341 - 310 = 31 over items of 250, 30 and 30.
    const adjustment = { kind: "adjustment", name: "ปรับยอด", value: 31, unit: "baht", rule: "in_proportion", amount: 31 };
    const parts = [{ items: 250, lines: [25] }, { items: 30, lines: [3] }, { items: 30, lines: [3] }];
    const withParts = (list: Array<Record<string, unknown>>) => withoutAmounts(list).map((p, i) => ({ ...p, parts: parts[i] }));
    expect(withoutLists(body)).toEqual({ ...withoutLists(captured), chargeLines: [adjustment] });
    expect(withoutAmounts(body.participants)).toEqual(withParts(captured.participants));
    expect(withoutAmounts(body.participant)).toEqual(withParts(captured.participant));
  });

  it("amounts: the page spares the nobody's dish from the typed total's charge; the new model (spec #15 reference case) does not", () => {
    // Page: 60.00 dish stays 60.00 and 190 of items carry 341 - 60 (x1.124).
    expect(captured.participants.map((p) => p.amount)).toEqual([273.56, 33.72, 33.72]);
    // New: all 310 of items carry 341 (x1.1), the dish included.
    expect(body.participants.map((p: { amount: number }) => p.amount)).toEqual([275, 33, 33]);
  });
});
