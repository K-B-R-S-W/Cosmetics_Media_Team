/**
 * RUN 8 — two real identities in the local GoTrue stand-in.
 *
 * A (E2E_USER) is the existing suite user and keeps every current test working.
 * B exists so the shared-live-view spec can prove that two separate sign-ins
 * see the same team data. The access token encodes which user it belongs to;
 * any other email still fails exactly as before.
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

export const E2E_USER_B = {
  ...E2E_USER,
  id: "22222222-2222-4222-8222-222222222222",
  email: "b@media.cosmetics.lk",
  user_metadata: { full_name: "E2E Team B" },
};

export const E2E_USERS = [E2E_USER, E2E_USER_B];

function userKey(user) {
  return user.id === E2E_USER_B.id ? "b" : "a";
}

function userForEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  return E2E_USERS.find((user) => user.email.toLowerCase() === value) || null;
}

function userForKey(key) {
  if (key === "b") return E2E_USER_B;
  if (key === "a") return E2E_USER;
  return null;
}

function userForToken(authorization) {
  const auth = String(authorization || "");
  if (!auth.toLowerCase().startsWith("bearer e2e-access-")) return null;
  const token = auth.slice("bearer ".length);
  const key = token.slice("e2e-access-".length).split("-")[0];
  return userForKey(key);
}

function session(user) {
  return {
    access_token: `e2e-access-${userKey(user)}-${crypto.randomUUID()}`,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: `e2e-refresh-${userKey(user)}-${crypto.randomUUID()}`,
    user,
  };
}

let server = null;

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
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      if (body.grant_type === "refresh_token") {
        const key = String(body.refresh_token || "").slice("e2e-refresh-".length).split("-")[0];
        const refreshed = userForKey(key) || E2E_USER;
        return send(response, 200, session(refreshed));
      }
      const user = userForEmail(body.email);
      if (!user) {
        return send(response, 400, {
          error: "invalid_grant",
          error_description: "Invalid login credentials",
          msg: "Invalid login credentials",
        });
      }
      return send(response, 200, session(user));
    });
    return undefined;
  }
  if (url.pathname === "/auth/v1/user") {
    const user = userForToken(request.headers.authorization);
    if (!user) return send(response, 401, { error: "invalid_token", msg: "invalid JWT" });
    return send(response, 200, user);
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
