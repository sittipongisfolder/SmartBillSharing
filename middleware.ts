import { withAuth } from "next-auth/middleware";

// Pages for signed-in users are checked here, on the server, before any of the
// page is sent. Without a session the visitor goes to the login page and comes
// back to the page they asked for. Only that: the role is decided by the
// layouts (app/(user)/layout.tsx, app/admin/layout.tsx), because this reads
// the cookie, whose role can be stale. The public pages (home, login,
// register, the emailed link, password reset, a guest's invite and bill) are not listed.
export default withAuth({ pages: { signIn: "/login" } });

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/history/:path*",
    "/friends/:path*",
    "/settings/:path*",
    "/open-bill/:path*",
    "/bills/:path*",
    "/trips/:path*",
    "/lunch/:path*",
    "/admin/:path*",
  ],
};
