import { NextResponse } from "next/server";
import { withAuth } from "next-auth/middleware";

// Pages for signed-in users are checked here, on the server, before any of the
// page is sent. Without a session the visitor goes to the login page and comes
// back to the page they asked for. Admin pages also need the admin role; the
// admin layout checks it again against the account. The public pages (home,
// login, register, password reset, a guest's invite and bill) are not listed.
export default withAuth(
  function middleware(req) {
    const isAdminPage = req.nextUrl.pathname.startsWith("/admin");
    if (isAdminPage && req.nextauth.token?.role !== "admin") {
      return NextResponse.redirect(new URL("/dashboard", req.url));
    }
    return NextResponse.next();
  },
  { pages: { signIn: "/login" } },
);

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/history/:path*",
    "/friends/:path*",
    "/settings/:path*",
    "/open-bill/:path*",
    "/bills/:path*",
    "/admin/:path*",
  ],
};
