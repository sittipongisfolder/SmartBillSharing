/**
 * The one themed question FeedbackProvider shows at a time, and the page that
 * asked it. A question belongs to its page: when the person leaves that page
 * (Back, a link) while it is open, it is answered "no" and closed, so it never
 * sits over the next page, and the old page's action (a delete) never runs
 * from there (issue #61).
 *
 * "The page" is the URL path; a change of only the query string keeps the
 * question, since the same page is still on screen.
 *
 * Plain functions with no React, so tests can drive it in Node.
 */
export type QuestionSlot = {
  /** Shows a new question asked on `askedOn`; one still open counts as "no". */
  open: (resolve: (yes: boolean) => void, askedOn: string) => void;
  /** The person's answer; a second answer to the same question is ignored. */
  answer: (yes: boolean) => void;
  /** The path is now `nowOn`: answers "no" to a question asked on another path. Returns true when it closed one. */
  routeChanged: (nowOn: string) => boolean;
};

export function createQuestionSlot(): QuestionSlot {
  let pending: { resolve: (yes: boolean) => void; askedOn: string } | null = null;

  const answer = (yes: boolean) => {
    const asked = pending;
    pending = null;
    asked?.resolve(yes);
  };

  return {
    open(resolve, askedOn) {
      answer(false);
      pending = { resolve, askedOn };
    },
    answer,
    routeChanged(nowOn) {
      if (!pending || pending.askedOn === nowOn) return false;
      answer(false);
      return true;
    },
  };
}
