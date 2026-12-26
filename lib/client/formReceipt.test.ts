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
    expect(form.forSave()).toEqual(NO_RECEIPT);
  });

  it("keeps returning the receipt picked on this form", () => {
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

});

describe("a photo answer that arrives late (#52)", () => {
  it("never becomes the form's photo once a newer photo was picked, when it was not in use", () => {
    const form = createFormReceipt();
    const first = form.begin(); // photo A is uploading
    const second = form.begin(); // the person picks photo B before A answers
    form.set(EARLIER.url, EARLIER.publicId, first); // A answers late
    expect(form.forSave()).toEqual(NO_RECEIPT);
    form.set(PICKED.url, PICKED.publicId, second);
    expect(form.forSave().receiptImageUrl).toBe(PICKED.url);
  });

  it("never becomes the form's photo once the read was rejected", () => {
    const form = createFormReceipt();
    const pick = form.begin();
    form.drop(); // rejected while the upload runs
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

// Issue #69, decided by the owner: a bill keeps the latest photo picked, by
// upload-only or by an accepted read; a failed read leaves the earlier photo.
describe("which of two photos the bill keeps (#69)", () => {
  const A = { receiptImageUrl: EARLIER.url, receiptImagePublicId: EARLIER.publicId };
  const B = { receiptImageUrl: PICKED.url, receiptImagePublicId: PICKED.publicId };
  /** A form that already holds photo A, stored by upload-only. */
  function holdingA() {
    const form = createFormReceipt();
    form.set(A.receiptImageUrl, A.receiptImagePublicId, form.begin());
    return form;
  }

  it("keeps B once B's read is accepted and stored", () => {
    const form = holdingA();
    const b = form.begin();
    form.use(b);
    form.set(B.receiptImageUrl, B.receiptImagePublicId, b);
    expect(form.forSave()).toEqual(B);
  });

  it("keeps B when both were upload-only", () => {
    const form = holdingA();
    form.set(B.receiptImageUrl, B.receiptImagePublicId, form.begin());
    expect(form.forSave()).toEqual(B);
  });

  it("still holds A while B is being read, and after B's read failed", () => {
    const form = holdingA();
    form.begin(); // B is read; the read fails, so nothing more is said about it
    expect(form.forSave()).toEqual(A);
  });

  it("still holds A after B's read was rejected", () => {
    const form = holdingA();
    form.begin();
    form.drop();
    expect(form.forSave()).toEqual(A);
  });

  it("never sends A with the items read from B, even when B could not be stored", () => {
    const form = holdingA();
    form.use(form.begin()); // accepted; B's upload then fails
    expect(form.forSave()).toEqual(NO_RECEIPT);
  });

  it("takes A's own late answer when A was accepted, B was picked meanwhile and B's read failed", () => {
    const form = createFormReceipt();
    const a = form.begin();
    form.use(a); // accepted, its upload is still running
    form.begin(); // B is picked and its read fails
    form.set(A.receiptImageUrl, A.receiptImagePublicId, a);
    expect(form.forSave()).toEqual(A);
  });

  it("drops A's late answer once B took its place (#70), in either way B can", () => {
    for (const takeOver of [
      (form: ReturnType<typeof createFormReceipt>, b: number) => form.use(b),
      (form: ReturnType<typeof createFormReceipt>, b: number) => form.set(B.receiptImageUrl, B.receiptImagePublicId, b),
    ]) {
      const form = createFormReceipt();
      const a = form.begin();
      form.use(a);
      const b = form.begin();
      takeOver(form, b);
      const before = form.forSave();
      form.set(A.receiptImageUrl, A.receiptImagePublicId, a);
      expect(form.forSave()).toEqual(before);
    }
  });
});
