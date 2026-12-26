/**
 * Logs a failure by its codes, not the error itself: a mail server's answer can
 * quote the mail, its link and the address, and the database quotes the row.
 */
export function logErrorCodes(what: string, error: unknown): void {
  const { name, code, responseCode } = (error ?? {}) as { name?: string; code?: unknown; responseCode?: unknown };
  console.error(what, { name, code, responseCode });
}
