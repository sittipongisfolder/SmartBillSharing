import { after } from "next/server";
import { logErrorCodes } from "@/lib/errorCodes";

/** Runs `work`; a failure is only logged under `what`, for the operator. */
export async function runLogged(what: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logErrorCodes(`${what} failed after the answer:`, error);
  }
}

/**
 * Runs `work` beside the answer: nobody waits for it, so its time and its
 * failure do not show there. Next gets the promise, and on Vercel the function
 * stays up for it, within its time limit. Not a function: Next starts that only
 * when the answer has been taken, which never comes for a person who has closed
 * the page. Outside a request after() throws, and the work goes on without it.
 */
export function afterResponse(what: string, work: () => Promise<unknown>): void {
  const working = runLogged(what, work);
  try {
    after(working);
  } catch {
    // No request to keep alive.
  }
}
