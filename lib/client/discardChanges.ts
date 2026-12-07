/**
 * Closing a sheet that holds unsaved changes (issue #61): asked with the app's
 * own themed confirm (`useFeedback().confirm`), not the browser's
 * `window.confirm`, so the question and its buttons are Thai and styled.
 * Back and closing the tab still go through unsavedGuard.ts, where only the
 * browser can ask.
 */
import type { useFeedback } from "@/components/ui/Feedback";

/** What the kit's themed confirm takes (a type-only import: nothing of Feedback is loaded). */
export type ConfirmQuestion = Parameters<ReturnType<typeof useFeedback>["confirm"]>[0];

/** The question the history edit sheet asks; its body speaks about the bill. */
export const EDIT_BILL_DISCARD_QUESTION: ConfirmQuestion = {
  title: "ทิ้งการแก้ไขที่ยังไม่ได้บันทึก?",
  body: "สิ่งที่แก้ไว้ในบิลนี้จะหายไป",
  confirmText: "ทิ้งการแก้ไข",
  cancelText: "แก้ไขต่อ",
  danger: true,
};

/**
 * Resolves true when the sheet may close: nothing changed, or the person chose
 * to discard. While a save is running nothing asks and nothing closes: the save
 * closes the sheet itself when it is done, and a question still open then would
 * ask about edits that were just saved.
 */
export async function askBeforeDiscard(
  sheet: { changed: boolean; saving: boolean },
  question: ConfirmQuestion,
  confirm: (question: ConfirmQuestion) => Promise<boolean>,
): Promise<boolean> {
  if (sheet.saving) return false;
  if (!sheet.changed) return true;
  return confirm(question);
}
