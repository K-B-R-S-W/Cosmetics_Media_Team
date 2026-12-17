import { NextResponse } from "next/server";
import { ACCESS_HEADER, encodeAccess, isBanned, resolveAccess } from "@/lib/access";
import { departmentAccessEnabled } from "@/lib/departmentSwitch";
import {
  createMiddlewareSupabase,
  evaluateRequest,
  hasSupabaseAuthEnv,
  isPublicPath,
  resolveMiddlewareUser,
} from "@/lib/supabaseAuthMiddleware";

export async function middleware(request) {
  const { pathname, search } = request.nextUrl;

  // Only this middleware may say what the caller is allowed to do.
  request.headers.delete(ACCESS_HEADER);

  if (isPublicPath(pathname)) {
    const response = NextResponse.next({ request: { headers: new Headers(request.headers) } });
    // The invite/reset token lives in this page's query string. Never send the
    // URL to another origin through the Referer header.
    if (pathname === "/auth/confirm") {
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  }

  if (!hasSupabaseAuthEnv()) {
    return NextResponse.json({ error: "Authentication is not configured" }, { status: 503 });
  }

  let refreshedCookies = [];
  const setCookies = (cookiesToSet) => {
    cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
    refreshedCookies = cookiesToSet;
  };

  // getUser() (never getSession): a user deleted in the dashboard is rejected at once.
  let user = await resolveMiddlewareUser(request, {
    createClient: (incoming) => createMiddlewareSupabase(incoming, setCookies),
  });
  // Blocked on the Team page: treated as signed out, even while an old token is valid.
  if (user && isBanned(user)) user = null;

  const access = user
    ? resolveAccess(user, {
      ownerEmails: process.env.OWNER_EMAILS,
      enforced: await departmentAccessEnabled(),
    })
    : null;

  const decision = evaluateRequest({ pathname, search, user, hasEnv: true, access });

  let response;
  if (decision.type === "next") {
    const headers = new Headers(request.headers);
    if (access) headers.set(ACCESS_HEADER, encodeAccess(access));
    response = NextResponse.next({ request: { headers } });
  } else if (decision.type === "json") {
    response = NextResponse.json(decision.body, { status: decision.status });
  } else {
    response = NextResponse.redirect(new URL(decision.to, request.url));
  }
  refreshedCookies.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|logo.png|login-background.jpg|Favicon.png|icon.png).*)"],
};
