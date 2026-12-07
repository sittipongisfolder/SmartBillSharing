// Fixtures for the create-bill tests: the four people and the items of the
// approved mock (spec #15, "Reference cases").
import type { BillInput, ItemRow, Participant } from "./types";

export const ploy: Participant = { localId: "l-ploy", kind: "user", userId: "u-ploy", name: "พลอย" };
export const nok: Participant = { localId: "l-nok", kind: "user", userId: "u-nok", name: "นก" };
export const mint: Participant = { localId: "l-mint", kind: "guest_placeholder", name: "มิ้นท์" };
export const beam: Participant = { localId: "l-beam", kind: "guest", guestId: "g-beam", name: "บีม" };

export const four: Participant[] = [ploy, nok, mint, beam];

export function item(id: string, name: string, qty: string, price: string, assignedTo: string[] = []): ItemRow {
  return { id, name, qty, price, assignedTo };
}

/** Subtotal 545.00: 160 (Nok) + 220 (everyone) + 105 (Ploy and Beam) + 60. */
export function mockItems(sixtyDishFor: string[]): ItemRow[] {
  return [
    item("i1", "ข้าวผัด", "2", "80", ["l-nok"]),
    item("i2", "ต้มยำ", "4", "55", ["l-ploy", "l-nok", "l-mint", "l-beam"]),
    item("i3", "ส้มตำ", "1", "105", ["l-ploy", "l-beam"]),
    item("i4", "ปลาทอด", "1", "60", sixtyDishFor),
  ];
}

export function bill(over: Partial<BillInput>): BillInput {
  return {
    splitType: "equal",
    title: "ข้าวเที่ยง",
    description: "",
    items: [item("i1", "อาหาร", "1", "599.5")],
    participants: four,
    typedTotal: null,
    percent: {},
    ownerKey: "l-ploy",
    ...over,
  };
}
