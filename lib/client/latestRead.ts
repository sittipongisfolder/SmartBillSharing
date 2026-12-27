// Which answer a page shows when it reads the same thing several times and the
// answers come in another order, or not at all.

export function createReads() {
  let last = 0;
  let shown = 0;
  let stale = false;
  return {
    /** Starts a read; tell it how it ended. */
    begin() {
      const turn = ++last;
      return {
        /** Whether to show the answer: not over one that was asked for later. */
        arrived(): boolean {
          if (turn < shown) return false;
          shown = turn;
          if (turn === last) stale = false;
          return true;
        },
        failed() {
          if (turn === last) stale = true;
        },
      };
    },
    /** The newest read failed, so the page may show what is no longer so. */
    stale: () => stale,
  };
}
