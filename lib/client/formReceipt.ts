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
 * rejected the read; an answer for a photo replaced or given up is dropped.
 *
 * Issue #69: the bill keeps the latest photo that was used, by upload-only or
 * by an accepted read. Until a newer pick is used, the earlier photo stays, so
 * a failed or rejected read leaves it in place.
 *
 * Plain functions with no DOM, so tests drive it in Node.
 */

export type ReceiptFields = { receiptImageUrl: string; receiptImagePublicId: string };

export type FormReceipt = {
  /** A new photo was picked: returns its number. The photo in hand stays until this one is used. */
  begin(): number;
  /** This pick's read was accepted: it is the bill's photo from now on, stored yet or not, and the earlier one is forgotten. */
  use(pick: number): void;
  /** A photo of this form was uploaded, which also uses it. With the pick's number, an answer for a photo that was replaced or given up is dropped. */
  set(url: string, publicId: string, pick?: number): void;
  /** The newest pick was given up (its read was rejected): the earlier photo stays. */
  drop(): void;
  /** What the draft, save and publish requests send: empty when none was picked here. */
  forSave(): ReceiptFields;
};

export function createFormReceipt(): FormReceipt {
  let current: ReceiptFields | null = null;
  let newest = 0;
  // The pick the bill's photo comes from; its upload may still be running while a newer photo is read.
  let used = 0;
  return {
    begin() {
      newest += 1;
      return newest;
    },
    use(pick) {
      used = pick;
      current = null;
    },
    set(url, publicId, pick) {
      if (pick !== undefined) {
        if (pick !== newest && pick !== used) return;
        used = pick;
      }
      current = url ? { receiptImageUrl: url, receiptImagePublicId: publicId || "" } : null;
    },
    drop() {
      // An answer still on its way belongs to a photo the person gave up.
      newest += 1;
    },
    forSave() {
      return current ? { ...current } : { receiptImageUrl: "", receiptImagePublicId: "" };
    },
  };
}
