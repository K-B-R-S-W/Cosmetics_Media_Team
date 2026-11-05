/**
 * P4.2 STEP 0 — a local, GoTrue-compatible identity provider for Playwright.
 *
 * The app keeps its REAL auth path: the login page calls
 * `supabase.auth.signInWithPassword`, @supabase/ssr stores the session cookie, and the
 * middleware calls `auth.getUser()`. This server only replaces the remote identity
 * provider during tests (the Next dev server is started with NEXT_PUBLIC_SUPABASE_URL
 * pointing here), so nothing in src/ gains a bypass that could ship to production.
 *
 * Endpoints used by supabase-js v2:
 *   POST /auth/v1/token?grant_type=password        -> session
 *   POST /auth/v1/token?grant_type=refresh_token  -> session
 *   GET  /auth/v1/user                            -> the user (Bearer token)
 *   POST /auth/v1/logout                          -> 204
 */
import http from "node:http";
import crypto from "node:crypto";

export const FAKE_SUPABASE_PORT = 54321;
export const E2E_USER = {
  id: "11111111-1111-4111-8111-111111111111",
  aud: "authenticated",
  role: "authenticated",
  email: "e2e@media.cosmetics.lk",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  phone: "",
  confirmed_at: "2026-01-01T00:00:00Z",
  last_sign_in_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: { full_name: "E2E Media Team" },
  identities: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

let server = null;

function session() {
  return {
    access_token: `e2e-access-${crypto.randomUUID()}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: `e2e-refresh-${crypto.randomUUID()}`,
    user: E2E_USER,
  };
}

function send(response, status, body) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "cache-control": "no-store",
  });
  response.end(payload);
}

function handler(request, response) {
  const url = new URL(request.url, `http://127.0.0.1:${FAKE_SUPABASE_PORT}`);
  if (request.method === "OPTIONS") return send(response, 204);
  if (url.pathname === "/auth/v1/token") {
    // Any email/password combination signs the fixed E2E user in; a wrong email fails
    // the way GoTrue does, so the login page's error path stays testable.
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      if (body.email && body.email !== E2E_USER.email) {
        return send(response, 400, {
          error: "invalid_grant",
          error_description: "Invalid login credentials",
          msg: "Invalid login credentials",
        });
      }
      return send(response, 200, session());
    });
    return undefined;
  }
  if (url.pathname === "/auth/v1/user") {
    const auth = request.headers.authorization || "";
    if (!auth.toLowerCase().startsWith("bearer e2e-access-")) {
      return send(response, 401, { error: "invalid_token", msg: "invalid JWT" });
    }
    return send(response, 200, E2E_USER);
  }
  if (url.pathname === "/auth/v1/logout") return send(response, 204);
  if (url.pathname === "/auth/v1/health") return send(response, 200, { name: "fake-gotrue" });
  return send(response, 404, { error: "not_found", path: url.pathname });
}

/** Start the fake provider once per process; a second call is a no-op. */
export function ensureFakeSupabase(port = FAKE_SUPABASE_PORT) {
  if (server) return server;
  server = http.createServer(handler);
  server.on("error", (error) => {
    if (error.code !== "EADDRINUSE") throw error;
  });
  server.listen(port, "127.0.0.1");
  return server;
}

export function closeFakeSupabase() {
  if (!server) return;
  server.close();
  server = null;
}
