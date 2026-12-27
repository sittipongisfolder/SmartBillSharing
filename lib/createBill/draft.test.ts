import { describe, expect, it } from "vitest";
import { DRAFT_LIFETIME_MS } from "@/lib/billDraft";
import { formReducer, initialFormState, statusPill, type FormAction, type FormState } from "./formState";
import { DRAFT_EXPIRY_LINE, DRAFT_LIFETIME_HOURS, applyDraftRows, nextGuestName, readRefusal, waitingGuests } from "./draft";
import type { Participant } from "./types";

const owner: Participant = { localId: "o", kind: "user", userId: "u-o", name: "พลอย" };
const nok: Participant = { localId: "n", kind: "user", userId: "u-n", name: "นก" };
const slot = (localId: string, name: string): Participant => ({ localId, kind: "guest_placeholder", name });

function run(start: FormState, ...actions: FormAction[]): FormState {
  return actions.reduce(formReducer, start);
}
const fresh = () => run(initialFormState("equal", "o", "i1"), { type: "setOwner", userId: "u-o", name: "พลอย" });

describe("the draft's 24-hour line", () => {
  it("states the hours the server keeps a draft", () => {
    expect(DRAFT_LIFETIME_HOURS * 60 * 60 * 1000).toBe(DRAFT_LIFETIME_MS);
    expect(DRAFT_LIFETIME_HOURS).toBe(24);
    expect(DRAFT_EXPIRY_LINE).toBe("บันทึกเป็นฉบับร่างแล้ว หมดอายุใน 24 ชั่วโมง");
  });
});

describe("naming a Guest slot", () => {
  it("is Guest N, one more than the guests already on the list", () => {
    expect(nextGuestName([owner])).toBe("Guest 1");
    expect(nextGuestName([owner, slot("g1", "Guest 1")])).toBe("Guest 2");
    expect(nextGuestName([owner, { localId: "g", kind: "guest", guestId: "x", name: "Somchai" }, slot("g2", "Guest 2")])).toBe("Guest 3");
  });

  it("adding two slots through the form gives Guest 1 and Guest 2, as unclaimed slots", () => {
    const s = run(fresh(), { type: "addGuest", localId: "g1" }, { type: "addGuest", localId: "g2" });
    expect(s.participants.slice(1)).toEqual([slot("g1", "Guest 1"), slot("g2", "Guest 2")]);
    expect(waitingGuests(s.participants)).toBe(2);
  });
});

describe("a Guest joins while the form is open (rows from the server)", () => {
  const typed = () =>
    run(
      fresh(),
      { type: "setTitle", title: "เลี้ยงข้าว" },
      { type: "addPerson", person: nok },
      { type: "addGuest", localId: "g1" },
      { type: "addGuest", localId: "g2" },
    );
  const rows = [
    { _id: "d-o", kind: "user" as const, userId: "u-o", name: "พลอย" },
    { _id: "d-n", kind: "user" as const, userId: "u-n", name: "นก" },
    { _id: "d-g1", kind: "guest_placeholder" as const, name: "Guest 1" },
    { _id: "d-g2", kind: "guest_placeholder" as const, name: "Guest 2" },
  ];

  it("first sync only writes the server's ids back to the rows", () => {
    const s = formReducer(typed(), { type: "syncDraft", rows });
    expect(s.participants.map((p) => p.participantId)).toEqual(["d-o", "d-n", "d-g1", "d-g2"]);
    expect(waitingGuests(s.participants)).toBe(2);
  });

  it("the joined Guest's name replaces the slot; the other slot and the typed form stay", () => {
    const synced = formReducer(typed(), { type: "syncDraft", rows });
    const joined = [
      ...rows.slice(0, 2),
      { _id: "d-g1", kind: "guest" as const, guestId: "gid1", name: "Somchai", joinedAt: "2026-12-07T10:00:00.000Z" },
      rows[3],
    ];
    const s = formReducer(synced, { type: "syncDraft", rows: joined });
    expect(s.participants[2]).toMatchObject({ kind: "guest", name: "Somchai", guestId: "gid1", participantId: "d-g1", localId: "g1" });
    expect(s.participants[3]).toMatchObject({ kind: "guest_placeholder", name: "Guest 2" });
    expect(waitingGuests(s.participants)).toBe(1);
    expect(s.title).toBe("เลี้ยงข้าว");
  });

  it("a row the person removed does not come back with the next refresh", () => {
    const synced = formReducer(typed(), { type: "syncDraft", rows });
    const removed = formReducer(synced, { type: "removePerson", localId: "g2" });
    const again = formReducer(removed, { type: "syncDraft", rows });
    expect(again.participants.map((p) => p.localId)).toEqual(["o", "n", "g1"]);
  });

  it("an empty answer changes nothing", () => {
    const s = typed();
    expect(applyDraftRows(s.participants, [])).toEqual(s.participants);
  });
});

describe("the pill while a Guest slot is open", () => {
  const priced = () =>
    run(fresh(), { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", price: "599.5" } }, { type: "addPerson", person: nok });

  it("says how many Guests are awaited, and goes back to the ok text when all joined", () => {
    const one = formReducer(priced(), { type: "addGuest", localId: "g1" });
    expect(statusPill(one)).toEqual({ tone: "wait", text: "รอ Guest 1 เข้าร่วม" });
    const two = formReducer(one, { type: "addGuest", localId: "g2" });
    expect(statusPill(two)).toEqual({ tone: "wait", text: "รอ Guest 2 เข้าร่วม" });
    const joined = formReducer(two, {
      type: "syncDraft",
      rows: [
        { _id: "a", kind: "user", userId: "u-o", name: "พลอย" },
        { _id: "b", kind: "user", userId: "u-n", name: "นก" },
        { _id: "c", kind: "guest", guestId: "g-c", name: "Somchai" },
        { _id: "d", kind: "guest", guestId: "g-d", name: "Mai" },
      ],
    });
    expect(statusPill(joined)).toEqual({ tone: "ok", text: "หารครบ 4 คน" });
  });
});

describe("starting again after a refused draft (เริ่มใหม่ (เก็บรายการไว้))", () => {
  it("keeps the title, items, total, type and friends; guests become empty slots with no server ids", () => {
    const s = run(
      fresh(),
      { type: "setTitle", title: "เลี้ยงข้าว" },
      { type: "updateItem", id: "i1", patch: { name: "ข้าวผัด", qty: "2", price: "80" } },
      { type: "typeTotal", value: 199.5 },
      { type: "addPerson", person: nok },
      { type: "addGuest", localId: "g1" },
      {
        type: "syncDraft",
        rows: [
          { _id: "d-o", kind: "user", userId: "u-o", name: "พลอย" },
          { _id: "d-n", kind: "user", userId: "u-n", name: "นก" },
          { _id: "d-g1", kind: "guest", guestId: "gid", name: "Somchai", joinedAt: "2026-12-07T10:00:00.000Z" },
        ],
      },
    );
    const again = formReducer(s, { type: "restartKeepingItems" });
    expect(again.title).toBe("เลี้ยงข้าว");
    expect(again.items).toEqual(s.items);
    expect(again.typedTotal).toBe(199.5);
    expect(again.splitType).toBe("equal");
    expect(again.participants).toEqual([
      { localId: "o", kind: "user", userId: "u-o", name: "พลอย" },
      { localId: "n", kind: "user", userId: "u-n", name: "นก" },
      { localId: "g1", kind: "guest_placeholder", name: "Somchai" },
    ]);
  });
});

describe("reading a refusal from the server (the field the screen shows)", () => {
  it("shows the `error` text, and offers a restart only when the draft itself is gone or changed (404, 409)", () => {
    const gone = readRefusal(404, JSON.stringify({ error: "ไม่พบฉบับร่างนี้ อาจหมดอายุแล้ว กรุณาเริ่มสร้างบิลใหม่" }));
    expect(gone).toEqual({ text: "ไม่พบฉบับร่างนี้ อาจหมดอายุแล้ว กรุณาเริ่มสร้างบิลใหม่", restartable: true });
    expect(readRefusal(409, JSON.stringify({ error: "บิลนี้เปิดไปแล้ว" }))).toEqual({ text: "บิลนี้เปิดไปแล้ว", restartable: true });
    const guests = readRefusal(400, JSON.stringify({ error: "ยังมี Guest ที่ยังไม่ได้เข้าร่วม ให้ Guest เปิดลิงก์เชิญให้ครบ" }));
    expect(guests).toEqual({ text: "ยังมี Guest ที่ยังไม่ได้เข้าร่วม ให้ Guest เปิดลิงก์เชิญให้ครบ", restartable: false });
  });

  it("also reads a `message` field, and never shows an English code or a page of HTML", () => {
    expect(readRefusal(400, JSON.stringify({ message: "กรุณากรอกชื่อบิล" })).text).toBe("กรุณากรอกชื่อบิล");
    expect(readRefusal(500, "<html>Internal Server Error</html>")).toEqual({
      text: "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง",
      restartable: false,
    });
    expect(readRefusal(404, JSON.stringify({ error: "Bill not found" })).restartable).toBe(true);
  });
});

describe("a slot removed on screen while the server still holds its row", () => {
  const held = [
    { _id: "d-o", kind: "user" as const, userId: "u-o", name: "พลอย" },
    { _id: "d-g1", kind: "guest" as const, guestId: "gx", name: "Somchai", joinedAt: "2026-12-07T00:00:00Z" },
  ];

  it("add, sync, remove, add: the refresh does not give the new slot the removed slot's Guest", () => {
    const synced = run(fresh(), { type: "addGuest", localId: "g1" }, { type: "syncDraft", rows: [held[0], { ...held[1], kind: "guest_placeholder" }] });
    const s = run(synced, { type: "removePerson", localId: "g1" }, { type: "addGuest", localId: "g2" }, { type: "syncDraft", rows: held, idsOnly: true });
    const fresher = s.participants[1];
    expect(fresher.localId).toBe("g2");
    expect(fresher.kind).toBe("guest_placeholder");
    expect(fresher.participantId).toBeUndefined();
    expect(fresher.guestId).toBeUndefined();
  });

  it("a refresh still shows a joined Guest on the slot that holds that row's id", () => {
    const synced = run(fresh(), { type: "addGuest", localId: "g1" }, { type: "syncDraft", rows: [held[0], { ...held[1], kind: "guest_placeholder" }] });
    const s = formReducer(synced, { type: "syncDraft", rows: held, idsOnly: true });
    expect(s.participants[1].name).toBe("Somchai");
    expect(s.participants[1].kind).toBe("guest");
  });
});

describe("naming after a removal", () => {
  it("never reuses a number that is still on the list", () => {
    const s = run(fresh(), { type: "addGuest", localId: "g1" }, { type: "addGuest", localId: "g2" }, { type: "removePerson", localId: "g1" }, { type: "addGuest", localId: "g3" });
    expect(s.participants.slice(1).map((p) => p.name)).toEqual(["Guest 2", "Guest 3"]);
  });
});
