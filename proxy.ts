import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { safeRedirect } from "@/lib/utils";

// /trips list requires auth; /trips/[id] detail pages handle auth themselves via access_token.
// /messages/new is open to signed-out users (pre-booking inquiry form); other /messages/* are protected.
const PROTECTED_GUEST_PATHS = ["/profile", "/favorites"];
const PROTECTED_HOST_PATHS = ["/host"];
const AUTH_PATHS = ["/login", "/register"];

export async function proxy(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh session — do not remove this block. getClaims checks the token
  // against the project's signing keys locally, so it doesn't call the Auth
  // server on every request and link prefetch the way getUser does.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims.sub ? data.claims : null;

  const pathname = request.nextUrl.pathname;

  // Signed-in users skip the auth pages and carry on where they were headed.
  // A token can outlive its session, as on another device when an account is
  // closed, so ask Auth here. Otherwise /login and /profile send them in circles.
  if (user && AUTH_PATHS.some((p) => pathname.startsWith(p))) {
    const { data: live } = await supabase.auth.getUser();
    if (live.user) {
      const next = safeRedirect(request.nextUrl.searchParams.get("redirectTo"));
      return NextResponse.redirect(new URL(next, request.url));
    }
  }

  const isProtected =
    PROTECTED_GUEST_PATHS.some((p) => pathname.startsWith(p)) ||
    // /trips list requires sign-in; /trips/[id] detail pages let through (page checks access_token).
    pathname === "/trips" ||
    // /messages/new is an open inquiry form; all other /messages/* require sign-in.
    (pathname.startsWith("/messages") && pathname !== "/messages/new") ||
    // Whole segments, so public host pages at /hosts/[id] stay public.
    PROTECTED_HOST_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  if (!user && isProtected) {
    const loginUrl = new URL("/login", request.url);
    // Keep the query so booking dates survive the trip through login.
    loginUrl.searchParams.set("redirectTo", pathname + request.nextUrl.search);
    return NextResponse.redirect(loginUrl);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
