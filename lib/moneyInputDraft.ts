/**
 * The text a money field holds the moment it gets focus. A typed value is
 * edited as a plain number ("200.00" becomes "200"). A value the screen worked
 * out for the person (a derived percent or share) starts empty instead: the
 * person is about to type their own, and keys pressed after "100" would give
 * "10010" or "1033.33". The derived value stays visible as the placeholder.
 */
export function draftOnFocus(value: number | "", derived: boolean): string {
  if (value === "" || derived) return "";
  return String(Number(value));
}
