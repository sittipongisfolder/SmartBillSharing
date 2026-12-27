// What happens to an open window when its session ends. A session the server
// ended (expiry, suspension, "sign out other devices") sends the person to sign
// in, with the "session expired" banner. A sign-out the person pressed in
// another window of the same browser sends this one to sign in without the
// banner (issue #60). The window that signed out goes to /login by itself.
//
// next-auth posts the same "signout" message to the other windows for every
// signOut() call. A caller that signs out because the server already ended the
// session (SecurityBlocks' keepThisSession) first calls announceServerEnd(), so
// the other windows still show the banner.

/** The localStorage key next-auth uses to tell the other windows about a session change. */
const NEXTAUTH_MESSAGE_KEY = "nextauth.message";

/** The localStorage key this app uses to say the next sign-out was the server's doing. */
const SERVER_END_KEY = "smartbill.sessionEndedByServer";

/** Why another window of this browser ended the session, as far as this window was told. */
export type SessionEndCause = "server" | "onPurpose" | null;

/** True for the message next-auth's signOut() leaves for the other windows. */
export function isSignOutMessage(key: string | null, newValue: string | null): boolean {
  if (key !== NEXTAUTH_MESSAGE_KEY || !newValue) return false;
  try {
    const message = JSON.parse(newValue) as { event?: unknown; data?: { trigger?: unknown } } | null;
    return message?.event === "session" && message.data?.trigger === "signout";
  } catch {
    return false;
  }
}

/**
 * The cause after one storage event. The server's mark sticks: the sign-out
 * message that follows it does not turn it into a sign-out on purpose.
 */
export function nextSessionEndCause(
  current: SessionEndCause,
  key: string | null,
  newValue: string | null,
): SessionEndCause {
  if (key === SERVER_END_KEY && newValue) return "server";
  if (isSignOutMessage(key, newValue)) return current === "server" ? "server" : "onPurpose";
  return current;
}

/** Tells the other windows that the sign-out about to happen was forced by the server. */
export function announceServerEnd(storage?: Pick<Storage, "setItem">): void {
  try {
    // A new value each time: a storage event fires only when the value changes.
    (storage ?? window.localStorage).setItem(SERVER_END_KEY, String(Date.now()));
  } catch {
    // Storage blocked: the other windows show no banner, as for a sign-out.
  }
}

/** Where a window whose session is gone goes, or null to stay (already on /login). */
export function sessionEndRedirect({
  signedOutOnPurpose,
  pathname,
  returnTo,
}: {
  signedOutOnPurpose: boolean;
  pathname: string;
  returnTo: string;
}): string | null {
  if (pathname === "/login") return null;
  const banner = signedOutOnPurpose ? "" : "sessionExpired=1&";
  return `/login?${banner}callbackUrl=${encodeURIComponent(returnTo)}`;
}
