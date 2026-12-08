import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  PUBLIC_PATHS,
  evaluateRequest,
  isPublicPath,
  resolveMiddlewareUser,
  safeNextPath,
} from "../src/lib/supabaseAuthMiddleware.js";

const SIGNED_IN = { id: "user-1", email: "media@cosmetics.lk" };

function mockSupabase(user) {
  return {
    auth: {
      getUser: async () => ({ data: { user }, error: user ? null : { message: "no session" } }),
    },
  };
}

test("a signed-out page request redirects to /login with a next path", () => {
  const decision = evaluateRequest({ pathname: "/analyzer", search: "", user: null });
  assert.equal(decision.type, "redirect");
  assert.equal(decision.to, "/login?next=%2Fanalyzer");
});

test("a signed-out API request returns 401 JSON", () => {
  const decision = evaluateRequest({ pathname: "/api/analyze", search: "", user: null });
  assert.equal(decision.type, "json");
  assert.equal(decision.status, 401);
  assert.deepEqual(decision.body, { error: "Authentication required" });
});

test("/api/health and /login stay public", () => {
  for (const pathname of ["/login", "/api/health"]) {
    assert.equal(isPublicPath(pathname), true);
    assert.deepEqual(evaluateRequest({ pathname, user: null }), { type: "next" });
  }
  assert.equal(isPublicPath("/api/health/private"), false);
  assert.equal(isPublicPath("/api/analyze"), false);
});

test("the cron route is public because the route itself checks CRON_SECRET", () => {
  assert.equal(isPublicPath("/api/cron/competitor-scan"), true);
  assert.deepEqual(evaluateRequest({ pathname: "/api/cron/competitor-scan", user: null }), { type: "next" });
  assert.equal(isPublicPath("/api/cron"), false);
  // R2-10: a new cron route must not inherit the public prefix.
  assert.equal(isPublicPath("/api/cron/anything-else"), false);
  assert.deepEqual(evaluateRequest({ pathname: "/api/cron/anything-else", user: null }), {
    type: "json",
    status: 401,
    body: { error: "Authentication required" },
  });
});

test("R2-10 every cron route calls isCronAuthorized", () => {
  const root = new URL("../src/app/api/cron/", import.meta.url);
  const stack = [root];
  const found = [];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
      if (entry.isDirectory()) stack.push(url);
      else if (entry.name === "route.js") found.push(url);
    }
  }
  assert.ok(found.length > 0, "no cron routes found");
  for (const url of found) {
    const source = fs.readFileSync(url, "utf8");
    assert.match(source, /isCronAuthorized\(/, `${url.pathname} must call isCronAuthorized`);
  }
});

test("framework and icon assets stay public", () => {
  for (const pathname of ["/_next/static/chunk.js", "/_next/image/a.png", "/favicon.ico", "/logo.png"]) {
    assert.equal(isPublicPath(pathname), true, `${pathname} should be public`);
  }
  assert.equal(isPublicPath("/settings"), false);
});

test("a signed-in request passes through", () => {
  assert.deepEqual(evaluateRequest({ pathname: "/analyzer", user: SIGNED_IN }), { type: "next" });
  assert.deepEqual(evaluateRequest({ pathname: "/api/analyze", user: SIGNED_IN }), { type: "next" });
});

test("R9 the invite/confirm and forgot-password pages are the only new public routes", () => {
  assert.deepEqual(
    [...PUBLIC_PATHS].sort(),
    // RUN 15 / F2-07: /api/csp-report is public by necessity - browsers POST CSP
    // violation reports without cookies. It stores nothing and answers 204.
    // Trends adds one exact-path cron entry; its route enforces CRON_SECRET.
    [
      "/api/cron/competitor-scan",
      "/api/cron/prediction-checkpoints",
      "/api/cron/trends-cleanup",
      "/api/csp-report",
      "/api/health",
      "/auth/confirm",
      "/forgot-password",
      "/login",
    ],
  );

  assert.equal(isPublicPath("/api/csp-report"), true);
  assert.equal(isPublicPath("/api/csp-report/extra"), false, "exact match only");
  assert.equal(isPublicPath("/api/cron/trends-cleanup"), true);
  assert.equal(isPublicPath("/api/cron/trends-cleanup/extra"), false, "exact match only");

  for (const pathname of ["/auth/confirm", "/forgot-password"]) {
    assert.equal(isPublicPath(pathname), true, pathname);
    assert.deepEqual(evaluateRequest({ pathname, user: null }), { type: "next" });
  }

  // Exact matches only: no other auth-looking route may inherit public access.
  for (const pathname of [
    "/auth",
    "/auth/confirm/extra",
    "/auth/forgot-password",
    "/forgot-password/extra",
    "/reset-password",
    "/signup",
  ]) {
    assert.equal(isPublicPath(pathname), false, pathname);
  }

  // Every other page and API route stays protected.
  for (const pathname of ["/", "/analyzer", "/settings", "/competitors", "/api/settings", "/api/analyze"]) {
    assert.equal(isPublicPath(pathname), false, pathname);
    assert.notDeepEqual(evaluateRequest({ pathname, user: null }), { type: "next" }, pathname);
  }
});

test("R9 the confirm page sends Referrer-Policy: no-referrer", () => {
  const source = fs.readFileSync(new URL("../src/middleware.js", import.meta.url), "utf8");
  assert.match(source, /Referrer-Policy/);
  assert.match(source, /no-referrer/);
  assert.match(source, /\/auth\/confirm/);
});

test("next never becomes an open redirect", () => {
  assert.equal(safeNextPath("https://evil.com"), "/");
  assert.equal(safeNextPath("//evil.com"), "/");
  assert.equal(safeNextPath("/\\evil.com"), "/");
  assert.equal(safeNextPath("javascript:alert(1)"), "/");
  assert.equal(safeNextPath(""), "/");
  assert.equal(safeNextPath(null), "/");
  assert.equal(safeNextPath("/settings"), "/settings");
  assert.equal(safeNextPath("/analyzer?tab=2"), "/analyzer?tab=2");
  assert.equal(safeNextPath("/competitors?x=1#a"), "/competitors?x=1#a");
});

test("next rejects decoded control characters that collapse into protocol-relative URLs", () => {
  assert.equal(safeNextPath("/\t/evil.com"), "/");
  assert.equal(safeNextPath("/\x0b/x"), "/");
  assert.equal(safeNextPath("/\x00/x"), "/");
  assert.equal(safeNextPath("/\x7f/x"), "/");
  assert.equal(safeNextPath("/\r\n/evil.com"), "/");
  assert.equal(safeNextPath("/\\evil.com"), "/");
  assert.equal(safeNextPath("/%2F/evil.com"), "/%2F/evil.com");
});

test("missing Supabase env returns 503", () => {
  const decision = evaluateRequest({ pathname: "/analyzer", user: null, hasEnv: false });
  assert.equal(decision.type, "json");
  assert.equal(decision.status, 503);
  assert.match(decision.body.error, /not configured/i);
});

test("the middleware user lookup uses the Supabase client and fails closed", async () => {
  const signedIn = await resolveMiddlewareUser(
    { cookies: { getAll: () => [] } },
    { createClient: () => mockSupabase(SIGNED_IN) },
  );
  assert.equal(signedIn.email, "media@cosmetics.lk");

  const signedOut = await resolveMiddlewareUser(
    { cookies: { getAll: () => [] } },
    { createClient: () => mockSupabase(null) },
  );
  assert.equal(signedOut, null);

  const exploding = await resolveMiddlewareUser(
    { cookies: { getAll: () => [] } },
    { createClient: () => { throw new Error("auth server down"); } },
  );
  assert.equal(exploding, null);
});

test("the middleware verifies with getUser, never getSession, and has no Basic Auth", () => {
  const middleware = fs.readFileSync(new URL("../src/middleware.js", import.meta.url), "utf8");
  assert.match(middleware, /resolveMiddlewareUser/);
  assert.doesNotMatch(middleware, /getSession\(/);
  assert.doesNotMatch(middleware, /BASIC_AUTH|WWW-Authenticate|parseBasicAuthorization/);

  const helper = fs.readFileSync(new URL("../src/lib/supabaseAuthMiddleware.js", import.meta.url), "utf8");
  assert.match(helper, /auth\.getUser\(\)/);
  assert.doesNotMatch(helper, /getSession\(/);
});

test("the login page and sidebar expose sign-in and sign-out", () => {
  const login = fs.readFileSync(new URL("../src/app/login/page.jsx", import.meta.url), "utf8");
  assert.match(login, /signInWithPassword/);
  assert.match(login, /signInErrorMessage/);
  assert.match(login, /navigateHard/);
  assert.doesNotMatch(login, /router\.(replace|refresh)/);
  assert.doesNotMatch(login, /signUp\(|signInWithOAuth|signInWithOtp|resetPasswordForEmail/);
  const navigation = fs.readFileSync(new URL("../src/lib/loginNavigation.js", import.meta.url), "utf8");
  assert.match(navigation, /safeNextPath/);
  const loginErrors = fs.readFileSync(new URL("../src/lib/loginErrors.js", import.meta.url), "utf8");
  assert.match(loginErrors, /Invalid email or password/);
  assert.match(loginErrors, /Network error/);

  const nav = fs.readFileSync(new URL("../src/app/components/NavLinks.jsx", import.meta.url), "utf8");
  assert.match(nav, /signOut\(\s*\{\s*scope:\s*"local"\s*\}\s*\)/);
  assert.doesNotMatch(nav, /signOut\(\)/);
  assert.match(nav, /Sign out/);
  // P4.1 guards: the sidebar never renders the signed-in user's email or name.
  assert.doesNotMatch(nav, /user\?\.email|user\.email/);
  assert.doesNotMatch(nav, /full_name/);
});

test("created_by is taken from the server session, never from the request body", () => {
  const route = fs.readFileSync(new URL("../src/app/api/analyze/route.js", import.meta.url), "utf8");
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /created_by: user\?\.id/);
  assert.match(route, /created_by_email: user\?\.email/);
  assert.doesNotMatch(route, /created_by:\s*body\./);
  assert.doesNotMatch(route, /created_by_email:\s*body\./);
});
