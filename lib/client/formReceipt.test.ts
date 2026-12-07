import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFormReceipt } from "@/lib/client/formReceipt";

// Issue #58: the create-bill pages kept the uploaded receipt in localStorage,
// so a bill made without a receipt could be saved with the photo an earlier,
// abandoned form had uploaded. A browser updated from that version may still
// hold those keys, so the tests keep a localStorage that has them.

const EARLIER = {
  url: "https://res.cloudinary.com/demo/image/upload/v1/smart-bill/receipts/earlier.jpg",
  publicId: "smart-bill/receipts/earlier",
};
const PICKED = {
  url: "https://res.cloudinary.com/demo/image/upload/v1/smart-bill/receipts/picked.jpg",
  publicId: "smart-bill/receipts/picked",
};
const NO_RECEIPT = { receiptImageUrl: "", receiptImagePublicId: "" };

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size;
    },
  };
}

const g = globalThis as { localStorage?: unknown };

beforeEach(() => {
  g.localStorage = memoryStorage();
});
afterEach(() => {
  delete g.localStorage;
});

describe("the receipt a create-bill save sends (#58)", () => {
  it("sends no receipt for a form that picked none, whatever an earlier abandoned form uploaded", () => {
    const abandoned = createFormReceipt();
    abandoned.set(EARLIER.url, EARLIER.publicId);
    // the person leaves that form without saving, and opens a new one

    const next = createFormReceipt();
    expect(next.forSave()).toEqual(NO_RECEIPT);
  });

  it("sends no receipt when the browser still holds the keys the old pages wrote", () => {
    const storage = g.localStorage as ReturnType<typeof memoryStorage>;
    storage.setItem("ocrReceiptImageUrl", EARLIER.url);
    storage.setItem("ocrReceiptImagePublicId", EARLIER.publicId);

    const form = createFormReceipt();
    expect(form.has()).toBe(false);
    expect(form.forSave()).toEqual(NO_RECEIPT);
  });

  it("keeps returning the receipt picked on this form until it is cleared", () => {
    const form = createFormReceipt();
    form.set(PICKED.url, PICKED.publicId);

    const expected = { receiptImageUrl: PICKED.url, receiptImagePublicId: PICKED.publicId };
    expect(form.forSave()).toEqual(expected);
    expect(form.forSave()).toEqual(expected); // still there for a later save or publish
  });

  it("keeps each open form's receipt to itself (two tabs)", () => {
    const tabA = createFormReceipt();
    const tabB = createFormReceipt();
    tabA.set(PICKED.url, PICKED.publicId);

    expect(tabB.forSave()).toEqual(NO_RECEIPT);
    expect(tabA.forSave().receiptImageUrl).toBe(PICKED.url);
  });

  it("sends nothing after the receipt is cleared (new photo, rejected read, reset)", () => {
    const form = createFormReceipt();
    form.set(PICKED.url, PICKED.publicId);
    form.clear();

    expect(form.has()).toBe(false);
    expect(form.forSave()).toEqual(NO_RECEIPT);
  });
});

describe("a photo answer that arrives late (#52)", () => {
  it("never becomes the form's photo once a newer photo was picked", () => {
    const form = createFormReceipt();
    const first = form.begin(); // photo A is uploading
    const second = form.begin(); // the person picks photo B before A answers
    form.set(EARLIER.url, EARLIER.publicId, first); // A answers late
    expect(form.has()).toBe(false);
    form.set(PICKED.url, PICKED.publicId, second);
    expect(form.forSave().receiptImageUrl).toBe(PICKED.url);
  });

  it("never becomes the form's photo once the read was rejected or the form reset", () => {
    const form = createFormReceipt();
    const pick = form.begin();
    form.clear(); // rejected while the upload runs
    form.set(PICKED.url, PICKED.publicId, pick);
    expect(form.forSave()).toEqual(NO_RECEIPT);
  });

  it("is stored when it is still the current pick", () => {
    const form = createFormReceipt();
    const pick = form.begin();
    form.set(PICKED.url, PICKED.publicId, pick);
    expect(form.forSave()).toEqual({ receiptImageUrl: PICKED.url, receiptImagePublicId: PICKED.publicId });
  });
});
