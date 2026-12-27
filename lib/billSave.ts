// Saving a bill that was read, changed in memory and is about to be written
// back. A slip check may have counted a payment in between, and saving the old
// rows over it would lose the money.

import mongoose from "mongoose";

/** What a screen shows when the bill changed under a save. */
export const BILL_CHANGED_TEXT = "บิลนี้เพิ่งถูกแก้ไขจากที่อื่น กรุณาลองอีกครั้ง";

/**
 * Saves the document only if nobody has written the bill since it was read:
 * the database compares the version, and the save moves it on. False when it
 * lost that race and nothing was written. Mongoose alone does not compare the
 * version of a row that was stored without one.
 */
export async function saveIfUnchanged(doc: mongoose.Document): Promise<boolean> {
  doc.$where = { __v: doc.get("__v") ?? null };
  doc.increment();
  try {
    await doc.save();
    return true;
  } catch (error) {
    if (error instanceof mongoose.Error.VersionError || error instanceof mongoose.Error.DocumentNotFoundError) return false;
    throw error;
  }
}
