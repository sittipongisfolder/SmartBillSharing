import { describe, expect, it, vi } from "vitest";
import { askBeforeDiscard, EDIT_BILL_DISCARD_QUESTION } from "@/lib/client/discardChanges";

// Issue #61: closing the history edit sheet with changes asks with the app's
// themed confirm (Thai labels for staying and discarding), never the browser's.

const idle = { changed: false, saving: false };
const edited = { changed: true, saving: false };

describe("askBeforeDiscard", () => {
  it("asks the themed confirm when the sheet has changes", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    await askBeforeDiscard(edited, EDIT_BILL_DISCARD_QUESTION, confirm);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith(EDIT_BILL_DISCARD_QUESTION);
  });

  it("keeps the sheet open when the person chooses to stay", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    expect(await askBeforeDiscard(edited, EDIT_BILL_DISCARD_QUESTION, confirm)).toBe(false);
  });

  it("closes the sheet when the person chooses to discard", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    expect(await askBeforeDiscard(edited, EDIT_BILL_DISCARD_QUESTION, confirm)).toBe(true);
  });

  it("closes an unchanged sheet without asking", async () => {
    const confirm = vi.fn().mockResolvedValue(false);
    expect(await askBeforeDiscard(idle, EDIT_BILL_DISCARD_QUESTION, confirm)).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("neither asks nor closes while a save is running, changed or not", async () => {
    const confirm = vi.fn().mockResolvedValue(true);
    expect(await askBeforeDiscard({ changed: true, saving: true }, EDIT_BILL_DISCARD_QUESTION, confirm)).toBe(false);
    expect(await askBeforeDiscard({ changed: false, saving: true }, EDIT_BILL_DISCARD_QUESTION, confirm)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("EDIT_BILL_DISCARD_QUESTION", () => {
  it("labels the safe button 'keep editing' and the red one 'discard edits', in Thai", () => {
    expect(EDIT_BILL_DISCARD_QUESTION.cancelText).toBe("แก้ไขต่อ");
    expect(EDIT_BILL_DISCARD_QUESTION.confirmText).toBe("ทิ้งการแก้ไข");
    expect(EDIT_BILL_DISCARD_QUESTION.danger).toBe(true);
    expect(EDIT_BILL_DISCARD_QUESTION.title).toBe("ทิ้งการแก้ไขที่ยังไม่ได้บันทึก?");
  });
});
