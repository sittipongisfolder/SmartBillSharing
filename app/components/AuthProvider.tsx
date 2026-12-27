"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SessionContext, SessionProvider, useSession } from "next-auth/react";
import { navigateGuarded } from "@/lib/client/unsavedGuard";
import { nextSessionEndCause, readSessionState, refreshSession, sessionEndRedirect, type SessionEndCause } from "@/lib/client/sessionEnd";

/** A session lasts 30 minutes; it is looked at again this often. */
const SESSION_CHECK_SECONDS = 5 * 60;

/** How soon the server is asked again when it could not be asked. */
const RETRY_MS = 5_000;

// When a session that was there ends, the person goes to the login page, which
// says why, and comes back to where they were after signing in. A sign-out the
// person pressed in another window is not an expiry: no banner (issue #60).
// A sign-out forced by the server is, even when another window carried it out.
//
// next-auth drops the session when a request for it fails, too. Until the
// server has said that there is none, it is asked again, and the pages keep the
// session they had, if any (#144).
function SessionKeeper({ children }: { children: React.ReactNode }) {
  const current = useSession();
  const router = useRouter();
  const [held, setHeld] = useState<typeof current | null>(null);
  const pathname = usePathname();
  /** The page on which the server said that nobody is signed in: asked once per page, as a sign-in leads to another one. */
  const [signedOutOn, setSignedOutOn] = useState<string | null>(null);
  const endCause = useRef<SessionEndCause>(null);

  if (current.status === "authenticated" && held !== current) {
    setHeld(current);
    setSignedOutOn(null);
  }
  const inDoubt = current.status === "unauthenticated" && signedOutOn !== pathname;
  const hadSession = held !== null;

  // The window that signs out says so through localStorage before its session is
  // gone, so the reason is here before this window finds no session (#73).
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      endCause.current = nextSessionEndCause(endCause.current, event.key, event.newValue);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (current.status === "authenticated") endCause.current = null;
  }, [current.status]);

  useEffect(() => {
    if (!inDoubt) return;
    let stopped = false;
    let asking = false;

    const check = async () => {
      if (asking) return;
      asking = true;
      const state = await readSessionState();
      asking = false;
      if (stopped || state === "unknown") return;
      if (state === "live") return refreshSession();
      setSignedOutOn(pathname);
      setHeld(null);
      if (!hadSession) return;
      const target = sessionEndRedirect({
        signedOutOnPurpose: endCause.current === "onPurpose",
        pathname,
        returnTo: `${window.location.pathname}${window.location.search}`,
      });
      // The session is gone: nothing to ask about, and no spare history entry left behind.
      if (target) navigateGuarded(target, (url) => router.push(url), { ask: false });
    };

    const again = () => void check();
    again();
    const timer = window.setInterval(again, RETRY_MS);
    window.addEventListener("online", again);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("online", again);
    };
  }, [inDoubt, hadSession, pathname, router]);

  return <SessionContext.Provider value={inDoubt && held ? held : current}>{children}</SessionContext.Provider>;
}

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider refetchInterval={SESSION_CHECK_SECONDS} refetchOnWindowFocus>
      <SessionKeeper>{children}</SessionKeeper>
    </SessionProvider>
  );
}
