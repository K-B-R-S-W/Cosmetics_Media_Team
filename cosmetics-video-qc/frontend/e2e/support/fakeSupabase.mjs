/**
 * Local GoTrue stand-in for the Playwright suite.
 *
 * A (E2E_USER) and B (E2E_USER_B) are the original suite identities and keep
 * every existing test working. RUN 9 adds test-only accounts for the invite,
 * recovery, Settings and two-user flows. No real Supabase or Gmail call is
 * made: the Next dev server is pointed at this server by playwright.config.mjs.
 *
 * Invite/recovery tokens are test fixtures, not secrets:
 *   valid-invite*            one success per exact token, invite account
 *   valid-recovery*          one success per exact token, recovery account
 *   valid-recovery-two       one success, the second team member
 *   expired                  always an otp_expired error
 * The second use of any token returns the same otp_expired error.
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
  // Department access is switched on for the whole suite; the original accounts are IT,
  // so every existing spec keeps seeing every area.
  app_metadata: { provider: "email", providers: ["email"], department: "it" },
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

export const E2E_INVITE_USER = {
  ...E2E_USER,
  id: "33333333-3333-4333-8333-333333333333",
  email: "invite@media.cosmetics.lk",
  user_metadata: { full_name: "E2E Invited Member" },
};

export const E2E_RECOVERY_USER = {
  ...E2E_USER,
  id: "44444444-4444-4444-8444-444444444444",
  email: "reset@media.cosmetics.lk",
  user_metadata: { full_name: "E2E Reset Member" },
};

export const E2E_SETTINGS_USER = {
  ...E2E_USER,
  id: "55555555-5555-4555-8555-555555555555",
  email: "settings@media.cosmetics.lk",
  user_metadata: { full_name: "E2E Settings Member" },
};

export const E2E_TWO_USER = {
  ...E2E_USER,
  id: "66666666-6666-4666-8666-666666666666",
  email: "two@media.cosmetics.lk",
  user_metadata: { full_name: "E2E Second Reset" },
};

const withDepartment = (id, email, department) => ({
  ...E2E_USER,
  id,
  email,
  app_metadata: { provider: "email", providers: ["email"], ...(department ? { department } : {}) },
});

/** One account per access level, for department-access.spec.mjs. */
export const E2E_DEPARTMENT_USERS = {
  owner: withDepartment("77777777-7777-4777-8777-777777777771", "owner@media.cosmetics.lk", null),
  marketing: withDepartment("77777777-7777-4777-8777-777777777772", "marketing@media.cosmetics.lk", "marketing"),
  purchasing: withDepartment("77777777-7777-4777-8777-777777777773", "purchasing@media.cosmetics.lk", "purchasing"),
  none: withDepartment("77777777-7777-4777-8777-777777777774", "nobody@media.cosmetics.lk", null),
};

export const E2E_USERS = [
  ...Object.values(E2E_DEPARTMENT_USERS),
  E2E_USER,
  E2E_USER_B,
  E2E_INVITE_USER,
  E2E_RECOVERY_USER,
  E2E_SETTINGS_USER,
  E2E_TWO_USER,
];

// Test-only passwords. They are not secrets and never reach production.
export const E2E_PASSWORD = process.env.E2E_PASSWORD || "e2e-password";
export const E2E_INVITE_PASSWORD = "invite-new-pass9";
export const E2E_INVITE_WEAK_PASSWORD = "short9";
export const E2E_RECOVERY_OLD_PASSWORD = "old-password-r9";
export const E2E_RECOVERY_NEW_PASSWORD = "new-password-r9";
export const E2E_SETTINGS_OLD_PASSWORD = "settings-old-9";
export const E2E_SETTINGS_NEW_PASSWORD = "settings-new-9";
export const E2E_TWO_OLD_PASSWORD = "two-old-pass9";
export const E2E_TWO_NEW_PASSWORD = "two-new-pass9";
export const E2E_KEYBOARD_PASSWORD = "keyboard-pass9";

const USER_KEYS = new Map([
  [E2E_USER.id, "a"],
  [E2E_USER_B.id, "b"],
  [E2E_INVITE_USER.id, "invite"],
  [E2E_RECOVERY_USER.id, "reset"],
  [E2E_SETTINGS_USER.id, "settings"],
  [E2E_TWO_USER.id, "two"],
  ...Object.entries(E2E_DEPARTMENT_USERS).map(([name, user]) => [user.id, name]),
]);

// The invite account has no usable password until the invite token sets one.
const passwords = new Map([
  [E2E_USER.id, E2E_PASSWORD],
  [E2E_USER_B.id, E2E_PASSWORD],
  [E2E_INVITE_USER.id, crypto.randomUUID()],
  [E2E_RECOVERY_USER.id, E2E_RECOVERY_OLD_PASSWORD],
  [E2E_SETTINGS_USER.id, E2E_SETTINGS_OLD_PASSWORD],
  [E2E_TWO_USER.id, E2E_TWO_OLD_PASSWORD],
  ...Object.values(E2E_DEPARTMENT_USERS).map((user) => [user.id, E2E_PASSWORD]),
]);

const usedTokens = new Set();

/**
 * RUN 11 / F-27: one-shot tokens and mutated passwords are MODULE state, so a second
 * Playwright run in the same process (or a provider left over from a previous run)
 * started with every invite/recovery token already consumed. That made six auth specs
 * fail on run 2 that passed on run 1 — a test-isolation defect, not flakiness.
 *
 * The setup project calls this before signing in, so every run starts from the
 * documented fixture state.
 */
export function resetFakeSupabaseState() {
  usedTokens.clear();
  passwords.clear();
  passwords.set(E2E_USER.id, E2E_PASSWORD);
  passwords.set(E2E_USER_B.id, E2E_PASSWORD);
  passwords.set(E2E_INVITE_USER.id, crypto.randomUUID());
  passwords.set(E2E_RECOVERY_USER.id, E2E_RECOVERY_OLD_PASSWORD);
  passwords.set(E2E_SETTINGS_USER.id, E2E_SETTINGS_OLD_PASSWORD);
  passwords.set(E2E_TWO_USER.id, E2E_TWO_OLD_PASSWORD);
  for (const user of Object.values(E2E_DEPARTMENT_USERS)) passwords.set(user.id, E2E_PASSWORD);
}

function userKey(user) {
  return USER_KEYS.get(user.id) || "a";
}

function userForEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  return E2E_USERS.find((user) => user.email.toLowerCase() === value) || null;
}

function userForKey(key) {
  return E2E_USERS.find((user) => userKey(user) === key) || null;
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

function readJson(request, callback) {
  let raw = "";
  request.on("data", (chunk) => { raw += chunk; });
  request.on("end", () => {
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    callback(body);
  });
}

function otpExpired(response) {
  return send(response, 403, {
    code: 403,
    error_code: "otp_expired",
    msg: "Token has expired or is invalid",
  });
}

function verifyToken(body) {
  const token = String(body.token_hash || body.token || "");
  const type = String(body.type || "");
  if (!token || usedTokens.has(token)) return null;

  let user = null;
  if (type === "invite" && token.startsWith("valid-invite")) user = E2E_INVITE_USER;
  else if (type === "recovery" && token === "valid-recovery-two") user = E2E_TWO_USER;
  else if (type === "recovery" && token.startsWith("valid-recovery")) user = E2E_RECOVERY_USER;
  if (!user) return null;

  usedTokens.add(token);
  return user;
}

function handler(request, response) {
  const url = new URL(request.url, `http://127.0.0.1:${FAKE_SUPABASE_PORT}`);
  if (request.method === "OPTIONS") return send(response, 204);

  if (url.pathname === "/auth/v1/token") {
    readJson(request, (body) => {
      if (body.grant_type === "refresh_token") {
        const key = String(body.refresh_token || "").slice("e2e-refresh-".length).split("-")[0];
        const refreshed = userForKey(key) || E2E_USER;
        return send(response, 200, session(refreshed));
      }
      const user = userForEmail(body.email);
      const supplied = String(body.password ?? "");
      const expected = user ? passwords.get(user.id) : null;
      const established = user && (user.id === E2E_USER.id || user.id === E2E_USER_B.id);
      const accepted = expected && (supplied === expected || (established && supplied === "e2e-password"));
      if (!user || !accepted) {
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

  if (url.pathname === "/auth/v1/verify") {
    readJson(request, (body) => {
      const user = verifyToken(body);
      if (!user) return otpExpired(response);
      return send(response, 200, session(user));
    });
    return undefined;
  }

  if (url.pathname === "/auth/v1/recover") {
    readJson(request, (body) => {
      const email = String(body.email || "").trim().toLowerCase();
      if (email.startsWith("ratelimit")) {
        return send(response, 429, {
          code: 429,
          error_code: "over_email_send_rate_limit",
          msg: "Email rate limit exceeded",
        });
      }
      // Unknown and known addresses get the same success: no account probing.
      return send(response, 200, {});
    });
    return undefined;
  }

  if (url.pathname === "/auth/v1/user") {
    const user = userForToken(request.headers.authorization);
    if (!user) return send(response, 401, { error: "invalid_token", msg: "invalid JWT" });

    if (request.method === "PUT") {
      readJson(request, (body) => {
        if (typeof body.password === "string") {
          if (body.password.length < 10) {
            return send(response, 422, {
              code: 422,
              error_code: "weak_password",
              msg: "Password should be at least 10 characters",
            });
          }
          passwords.set(user.id, body.password);
        }
        return send(response, 200, user);
      });
      return undefined;
    }
    return send(response, 200, user);
  }

  if (url.pathname === "/rest/v1/settings" && url.searchParams.get("key") === "eq.department_access") {
    return send(response, 200, [{ value: { enabled: true } }]);
  }
  if (url.pathname === "/auth/v1/logout") return send(response, 204);
  if (url.pathname === "/auth/v1/health") return send(response, 200, { name: "fake-gotrue" });
  return send(response, 404, { error: "not_found", path: url.pathname });
}

/** Set once this process has verified that something answers on the port. */
let verifiedExisting = false;

/** Set when this process reused a provider it did not start. */
let usedExistingProvider = false;

/** Set when this process bound the provider port itself. */
let boundHere = false;

/**
 * Start the fake provider once per process.
 *
 * RUN 11 / F-27: EADDRINUSE used to be swallowed unconditionally, so a provider left
 * over from a PREVIOUS run was silently reused — with its one-shot tokens already
 * consumed — and six auth specs failed on run 2 that passed on run 1.
 *
 * Playwright also loads this module in every worker, so a second worker in the SAME
 * run legitimately sees the port taken by the first. Those two cases are told apart by
 * probing /auth/v1/health: our own provider answers `fake-gotrue`, anything else (or
 * nothing) is a foreign process and fails loudly.
 */
export async function ensureFakeSupabaseStrict(port = FAKE_SUPABASE_PORT) {
  if (server) return server;
  if (verifiedExisting) return null;

  const probing = typeof fetch === "function" && await fakeProviderAnswers(port);
  if (probing) {
    verifiedExisting = true;
    usedExistingProvider = true;
    return null;
  }

  server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  boundHere = true;
  return server;
}

/**
 * True when this process found a fake provider already answering instead of
 * binding the port itself. A provider that answers before the run starts is a
 * leftover from a previous run, with its one-shot tokens already consumed.
 */
export function usedAnExistingProvider() {
  return usedExistingProvider;
}

/** True when this process bound the fake provider port itself. */
export function boundFakeSupabaseHere() {
  return boundHere;
}

/** Does OUR fake provider already answer on this port? */
async function fakeProviderAnswers(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/auth/v1/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.name === "fake-gotrue";
  } catch (_) {
    return false;
  }
}

export function ensureFakeSupabase(port = FAKE_SUPABASE_PORT) {
  if (server) return server;
  server = http.createServer(handler);
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      const message = [
        `FATAL: the fake Supabase provider could not bind 127.0.0.1:${port} (EADDRINUSE).`,
        "Another process is already serving that port, probably a leftover Playwright run.",
        "Stop it first so every run starts from the documented fixture state:",
        `  Get-NetTCPConnection -LocalPort ${port} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`,
      ].join("\n");
      console.error(message);
      process.exitCode = 1;
      server = null;
      throw error;
    }
    throw error;
  });
  server.listen(port, "127.0.0.1");
  return server;
}

export async function closeFakeSupabase() {
  if (!server) return;
  const closing = server;
  server = null;
  boundHere = false;
  closing.closeAllConnections?.();
  await new Promise((resolve) => closing.close(() => resolve()));
}
