/**
 * The receipt photo uploaded on one create-bill form (issue #58).
 *
 * It lives only as long as the form: the pages used to keep it in
 * localStorage, so a bill made without a receipt could be saved with the photo
 * an earlier, abandoned form had uploaded (or one from another tab). Keys left
 * in a browser by those pages (`ocrReceiptImageUrl`, `ocrReceiptImagePublicId`)
 * are never read.
 *
 * Plain functions with no DOM, so tests drive it in Node.
 */

export type ReceiptFields = { receiptImageUrl: string; receiptImagePublicId: string };

export type FormReceipt = {
  /** A photo of this form was uploaded. */
  set(url: string, publicId: string): void;
  /** A new photo was picked, the read rejected or the form reset. */
  clear(): void;
  has(): boolean;
  /** What the draft, save and publish requests send: empty when none was picked here. */
  forSave(): ReceiptFields;
};

export function createFormReceipt(): FormReceipt {
  let current: ReceiptFields | null = null;
  return {
    set(url, publicId) {
      current = url ? { receiptImageUrl: url, receiptImagePublicId: publicId || "" } : null;
    },
    clear() {
      current = null;
    },
    has() {
      return current !== null;
    },
    forSave() {
      return current ? { ...current } : { receiptImageUrl: "", receiptImagePublicId: "" };
    },
  };
}
