/**
 * The receipt photo uploaded on one create-bill form (issue #58).
 *
 * It lives only as long as the form: the pages used to keep it in
 * localStorage, so a bill made without a receipt could be saved with the photo
 * an earlier, abandoned form had uploaded (or one from another tab). Keys left
 * in a browser by those pages (`ocrReceiptImageUrl`, `ocrReceiptImagePublicId`)
 * are never read.
 *
 * Issue #52 adds the pick number: an upload answers some seconds after the
 * person chose the photo, and by then they may have chosen another one or
 * rejected the read; an answer for an earlier pick is dropped.
 *
 * Plain functions with no DOM, so tests drive it in Node.
 */

export type ReceiptFields = { receiptImageUrl: string; receiptImagePublicId: string };

export type FormReceipt = {
  /** A new photo was picked: forgets the current one and returns this pick's number. */
  begin(): number;
  /** A photo of this form was uploaded. With the pick's number, an answer for an earlier pick is dropped. */
  set(url: string, publicId: string, pick?: number): void;
  /** The read was rejected or the form reset. */
  clear(): void;
  has(): boolean;
  /** What the draft, save and publish requests send: empty when none was picked here. */
  forSave(): ReceiptFields;
};

export function createFormReceipt(): FormReceipt {
  let current: ReceiptFields | null = null;
  let pick = 0;
  return {
    begin() {
      current = null;
      pick += 1;
      return pick;
    },
    set(url, publicId, forPick) {
      if (forPick !== undefined && forPick !== pick) return;
      current = url ? { receiptImageUrl: url, receiptImagePublicId: publicId || "" } : null;
    },
    clear() {
      current = null;
      // An upload still running belongs to a photo the person gave up.
      pick += 1;
    },
    has() {
      return current !== null;
    },
    forSave() {
      return current ? { ...current } : { receiptImageUrl: "", receiptImagePublicId: "" };
    },
  };
}
