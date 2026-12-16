import { createServerClient } from "@supabase/ssr";
import { authorizePath } from "./access.js";

// Public surface: the login page, the two email-link auth pages (invite/reset
// and forgot-password), the public health contract, the one Vercel cron route
// (it authenticates with CRON_SECRET itself) and framework/static assets. Cron
// routes are listed by exact path, never by prefix: a new /api/cron/* route
// must opt in explicitly or it requires a session.
export const PUBLIC_PATHS = [
  "/login",
  "/auth/confirm",
  "/forgot-password",
  "/api/health",
  "/api/cron/competitor-scan",
  // Trends video expiry. Exact path, like the entry above; the route enforces the
  // same CRON_SECRET bearer check before it touches storage.
  "/api/cron/trends-cleanup",
  "/api/cron/prediction-checkpoints",
  // RUN 15 / F2-07: browsers POST CSP violation reports without cookies. The route
  // logs one line, stores nothing, and returns 204, so an anonymous caller gains only
  // a log line. Exact path, like the other entries - never a prefix.
  "/api/csp-report",
];
const PUBLIC_PREFIXES = ["/_next/static/", "/_next/image/"];
const PUBLIC_FILES = [
  "/favicon.ico",
  "/logo.png",
  "/login-background.jpg",
  "/Favicon.png",
  "/icon.png",
  "/apple-touch-icon.png",
];

export function isPublicPath(pathname) {
  if (!pathname) return false;
  if (PUBLIC_PATHS.includes(pathname)) return true;
  if (PUBLIC_FILES.includes(pathname)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function hasSupabaseAuthEnv() {
  return Boolean(
    (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim()
    && (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim(),
  );
}

/**
 * Only same-origin relative paths are accepted for ?next=.
 * Anything absolute, protocol-relative, backslash-based or containing control
 * characters (which browsers strip, turning "/\t/evil.com" into "//evil.com")
 * collapses to "/".
 */
export function safeNextPath(value) {
  const raw = String(value || "").trim();
  if (!raw.startsWith("/") || /[\u0000-\u001f\u007f\\]/.test(raw)) return "/";
  try {
    const u = new URL(raw, "http://localhost");
    return u.origin === "http://localhost" ? u.pathname + u.search + u.hash : "/";
  } catch {
    return "/";
  }
}

export function createMiddlewareSupabase(request, setCookies = () => {}) {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const key = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  return createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet) => setCookies(cookiesToSet),
    },
  });
}

/**
 * Reads the user with getUser() (never getSession) so an account deleted in the
 * Supabase dashboard is rejected on the next request.
 */
export async function resolveMiddlewareUser(request, { createClient = createMiddlewareSupabase } = {}) {
  try {
    const supabase = createClient(request);
    const { data, error } = await supabase.auth.getUser();
    if (error) return null;
    return data?.user ?? null;
  } catch {
    // Auth server unreachable or cookies unreadable: fail closed as signed out.
    return null;
  }
}

/**
 * Pure routing decision so it can be unit tested without the Next runtime.
 * Returns { type: "next" } | { type: "redirect", to } | { type: "json", status, body }.
 */
export function evaluateRequest({ pathname, search = "", user = null, hasEnv = true, access = null }) {
  if (isPublicPath(pathname)) return { type: "next" };

  if (!hasEnv) {
    return {
      type: "json",
      status: 503,
      body: { error: "Authentication is not configured" },
    };
  }

  if (user) return access ? authorizePath(pathname, access) : { type: "next" };

  if (String(pathname || "").startsWith("/api/")) {
    return {
      type: "json",
      status: 401,
      body: { error: "Authentication required" },
    };
  }

  const next = safeNextPath(`${pathname || "/"}${search || ""}`);
  return {
    type: "redirect",
    to: next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`,
  };
}
