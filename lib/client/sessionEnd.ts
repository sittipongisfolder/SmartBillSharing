// What happens to an open window when its session ends. A session the server
// ended (expiry, suspension, "sign out other devices") sends the person to sign
// in, with the "session expired" banner. A sign-out the person pressed in
// another window of the same browser sends this one to sign in without the
// banner (issue #60). The window that signed out goes to /login by itself.
//
// next-auth posts the same "signout" message to the other windows for every
// signOut() call, but only once the session is gone: a "sign out" button calls
// announceSignOut() before it. A caller that signs out because the server already ended the
// session (SecurityBlocks' keepThisSession) first calls announceServerEnd(), so
// the other windows still show the banner.

/** The localStorage key next-auth uses to tell the other windows about a session change. */
const NEXTAUTH_MESSAGE_KEY = "nextauth.message";

/** The localStorage key this app uses to say the next sign-out was the server's doing. */
const SERVER_END_KEY = "smartbill.sessionEndedByServer";

/**
 * The localStorage key this app uses to say that the person pressed "sign out".
 * next-auth's own message is posted only after the session is gone, so a window
 * that asked for its session in between took it for an expiry (#73).
 */
const SIGN_OUT_KEY = "smartbill.signingOut";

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
  if ((key === SIGN_OUT_KEY && newValue) || isSignOutMessage(key, newValue)) return current === "server" ? "server" : "onPurpose";
  return current;
}

type Store = Pick<Storage, "setItem">;

function announce(key: string, storage?: Store): void {
  try {
    // A new value each time: a storage event fires only when the value changes.
    (storage ?? window.localStorage).setItem(key, String(Date.now()));
  } catch {
    // Storage blocked: next-auth's own message is blocked too, and the other windows learn nothing.
  }
}

/** Tells the other windows that the sign-out about to happen was forced by the server. */
export const announceServerEnd = (storage?: Store): void => announce(SERVER_END_KEY, storage);

/** Tells the other windows that the person is signing out: call it before next-auth's signOut(). */
export const announceSignOut = (storage?: Store): void => announce(SIGN_OUT_KEY, storage);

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

/** What the server says of this browser's session; "unknown" when it could not be asked. */
export type SessionState = "live" | "ended" | "unknown";

/** A request that hangs must not hold back the next one for longer than this. */
const READ_LIMIT_MS = 10_000;

/**
 * Asks for the session itself: next-auth's getSession() answers null for a
 * session that ended and for a request that failed alike (#144).
 */
export async function readSessionState(ask: typeof fetch = fetch): Promise<SessionState> {
  try {
    const res = await ask("/api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(READ_LIMIT_MS) });
    if (!res.ok) return "unknown";
    const session = (await res.json()) as { user?: unknown } | null;
    return session?.user ? "live" : "ended";
  } catch {
    return "unknown";
  }
}

/** Makes this window's next-auth ask for its session again, as a message from another window does. */
export function refreshSession(): void {
  const newValue = JSON.stringify({ event: "session", data: { trigger: "getSession" }, timestamp: Math.floor(Date.now() / 1000) });
  window.dispatchEvent(new StorageEvent("storage", { key: NEXTAUTH_MESSAGE_KEY, newValue }));
}
