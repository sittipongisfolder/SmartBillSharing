import { after } from "next/server";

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
      // Codes only: a mail server's answer can quote the mail, its link and the address.
      const { name, code, responseCode } = error as { name?: string; code?: unknown; responseCode?: unknown };
      console.error(`${what} failed after the answer:`, { name, code, responseCode });
    }
  });
}
