"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SessionProvider, useSession } from "next-auth/react";

/** A session lasts 30 minutes; it is looked at again this often. */
const SESSION_CHECK_SECONDS = 5 * 60;

// When a session that was there ends, the person goes to the login page, which
// says why, and comes back to where they were after signing in.
function SessionExpiryWatcher() {
  const { status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const hadAuthenticated = useRef(false);
  const hasHandledExpiry = useRef(false);

  useEffect(() => {
    if (status === "authenticated") {
      hadAuthenticated.current = true;
      hasHandledExpiry.current = false;
      return;
    }

    if (status === "unauthenticated" && hadAuthenticated.current && !hasHandledExpiry.current) {
      hasHandledExpiry.current = true;
      if (pathname !== "/login") {
        const returnTo = `${window.location.pathname}${window.location.search}`;
        router.push(`/login?sessionExpired=1&callbackUrl=${encodeURIComponent(returnTo)}`);
      }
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
