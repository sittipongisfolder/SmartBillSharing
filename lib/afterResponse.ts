import { after } from "next/server";
import { logErrorCodes } from "@/lib/errorCodes";

/**
 * Runs `work` once the answer has been sent, so its time and its failure do not
 * show in the answer. On Vercel the function stays up for it, within its time
 * limit. Only inside a request: Next's after() throws elsewhere, so a test that
 * calls a route mocks it. A failure is logged under `what`, for the operator.
 */
export function afterResponse(what: string, work: () => Promise<unknown>): void {
  after(async () => {
    try {
      await work();
    } catch (error) {
      logErrorCodes(`${what} failed after the answer:`, error);
    }
  });
}
