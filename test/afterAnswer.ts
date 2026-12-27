// Stands in for `after` of next/server, which needs a running Next server: the
// work a route hands over, already begun, is kept here until the test waits for it.
// Usage: vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: later }));

type Task = Promise<unknown> | (() => unknown);
const left: Task[] = [];
let instead: ((task: Task) => void) | null = null;

export const later = (task: Task) => (instead ? instead(task) : void left.push(task));
export const leftForLater = () => left.length;

/** Another `after` for one test; null puts this one back. */
export const replaceAfter = (fn: typeof instead) => { instead = fn; };

export async function runAfterAnswer(): Promise<void> {
  await Promise.all(left.splice(0).map((task) => (typeof task === "function" ? task() : task)));
}
