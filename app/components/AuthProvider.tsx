"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SessionProvider, useSession } from "next-auth/react";
import { navigateGuarded } from "@/lib/client/unsavedGuard";
import { nextSessionEndCause, sessionEndRedirect, type SessionEndCause } from "@/lib/client/sessionEnd";

/** A session lasts 30 minutes; it is looked at again this often. */
const SESSION_CHECK_SECONDS = 5 * 60;

// When a session that was there ends, the person goes to the login page, which
// says why, and comes back to where they were after signing in. A sign-out the
// person pressed in another window is not an expiry: no banner (issue #60).
// A sign-out forced by the server is, even when another window carried it out.
function SessionExpiryWatcher() {
  const { status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const hadAuthenticated = useRef(false);
  const hasHandledExpiry = useRef(false);
  const endCause = useRef<SessionEndCause>(null);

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
    if (status === "authenticated") {
      hadAuthenticated.current = true;
      hasHandledExpiry.current = false;
      endCause.current = null;
      return;
    }

    if (status === "unauthenticated" && hadAuthenticated.current && !hasHandledExpiry.current) {
      hasHandledExpiry.current = true;
      const target = sessionEndRedirect({
        signedOutOnPurpose: endCause.current === "onPurpose",
        pathname,
        returnTo: `${window.location.pathname}${window.location.search}`,
      });
      // The session is gone: nothing to ask about, and no spare history entry left behind.
      if (target) navigateGuarded(target, (url) => router.push(url), { ask: false });
    }
  }, [status, pathname, router]);

  return null;
}

export default function AuthProvider({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider refetchInterval={SESSION_CHECK_SECONDS} refetchOnWindowFocus>
      <SessionExpiryWatcher />
      {children}
    </SessionProvider>
  );
}
