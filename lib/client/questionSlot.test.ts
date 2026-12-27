import { describe, expect, it } from "vitest";
import { createQuestionSlot } from "@/lib/client/questionSlot";

// Issue #61 (review): a themed question must not outlive the page that asked it.
// Back to another page while "discard edits?" or "delete bill?" is open used to
// leave the question over the next page, and answering it there still ran the
// old page's action (the DELETE). A page change now answers it "no".

/** Asks on `path` and returns how the question was answered ("pending" while open). */
function ask(slot: ReturnType<typeof createQuestionSlot>, path: string) {
  const result: { value: boolean | "pending" } = { value: "pending" };
  slot.open((yes) => {
    result.value = yes;
  }, path);
  return result;
}

describe("createQuestionSlot", () => {
  it("answers an open question 'no' when the page changes", () => {
    const slot = createQuestionSlot();
    const asked = ask(slot, "/history");
    expect(slot.routeChanged("/dashboard")).toBe(true);
    expect(asked.value).toBe(false);
    // Closed: a further page change finds nothing to answer.
    expect(slot.routeChanged("/history")).toBe(false);
  });

  it("keeps a question the new page asked right after the change", () => {
    // The new page's own effects run before the provider's route effect.
    const slot = createQuestionSlot();
    const asked = ask(slot, "/dashboard");
    expect(slot.routeChanged("/dashboard")).toBe(false);
    expect(asked.value).toBe("pending");
  });

  it("does nothing on a page change when no question is open", () => {
    const slot = createQuestionSlot();
    expect(slot.routeChanged("/dashboard")).toBe(false);
  });

  it("does not answer twice: a question answered by the person ignores a later page change", () => {
    const slot = createQuestionSlot();
    const answers: boolean[] = [];
    slot.open((yes) => answers.push(yes), "/history");
    slot.answer(true);
    expect(slot.routeChanged("/dashboard")).toBe(false);
    expect(answers).toEqual([true]);
  });

  it("passes the person's answer through and closes the question", () => {
    const slot = createQuestionSlot();
    const asked = ask(slot, "/history");
    slot.answer(true);
    expect(asked.value).toBe(true);
    // Closed: a page change finds nothing to answer.
    expect(slot.routeChanged("/dashboard")).toBe(false);
  });

  it("counts a first question as 'no' when a second one opens", () => {
    const slot = createQuestionSlot();
    const first = ask(slot, "/history");
    const second = ask(slot, "/history");
    expect(first.value).toBe(false);
    expect(second.value).toBe("pending");
  });
});
