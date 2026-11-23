import { NextResponse } from "next/server";
import {
  createMiddlewareSupabase,
  evaluateRequest,
  hasSupabaseAuthEnv,
  isPublicPath,
  resolveMiddlewareUser,
} from "@/lib/supabaseAuthMiddleware";

export async function middleware(request) {
  const { pathname, search } = request.nextUrl;

  if (isPublicPath(pathname)) {
    const response = NextResponse.next();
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

  let response = NextResponse.next({ request });
  const setCookies = (cookiesToSet) => {
    cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
    response = NextResponse.next({ request });
    cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
  };

  // getUser() (never getSession): a user deleted in the dashboard is rejected at once.
  const user = await resolveMiddlewareUser(request, {
    createClient: (incoming) => createMiddlewareSupabase(incoming, setCookies),
  });

  const decision = evaluateRequest({ pathname, search, user, hasEnv: true });

  if (decision.type === "next") return response;

  if (decision.type === "json") {
    return NextResponse.json(decision.body, { status: decision.status });
  }

  const redirect = NextResponse.redirect(new URL(decision.to, request.url));
  response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|logo.png|login-background.jpg|Favicon.png|icon.png).*)"],
};

