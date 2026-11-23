/**
 * RUN 11 / F-06: one place that knows what a 401 means.
 *
 * Every page fetch treated a 401 like any other failure, so an expired session showed
 * "Authentication required" inline as if it were a data bug — and the dashboard kept
 * polling every 8 s. This helper centralises the rule: on 401 stop and go to /login
 * with a same-origin next path; never surface the raw auth text.
 */

export const AUTH_EXPIRED_MESSAGE = "Your session has expired. Please sign in again.";

/**
 * Build the login URL for the CURRENT page.
 *
 * Only a same-origin path is ever put in `next`, matching safeNextPath() in
 * supabaseAuthMiddleware.js: anything absolute or protocol-relative collapses to "/".
 */
export function loginRedirectPath(pathname, search = "") {
  const raw = `${pathname || "/"}${search || ""}`;
  if (!raw.startsWith("/") || raw.startsWith("//") || /[\u0000-\u001f\u007f\\]/.test(raw)) {
    return "/login";
  }
  if (raw === "/login" || raw.startsWith("/login?")) return "/login";
  return `/login?next=${encodeURIComponent(raw)}`;
}

/**
 * Fetch JSON with session-expiry handling.
 *
 * Returns { ok, status, data, unauthorized }.
 *  - `unauthorized` is true on 401. The caller should stop polling and not render an
 *    error: `redirect()` has already been asked to navigate.
 *  - `data` is the parsed body, or {} when the body is not JSON (a 502 HTML page,
 *    an empty 204, a truncated response) so no caller has to guess.
 */
export async function fetchJson(url, { redirect = null, ...init } = {}) {
  const response = await fetch(url, init);
  let data = {};
  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }

  if (response.status === 401) {
    if (typeof redirect === "function") {
      redirect(loginRedirectPath(
        typeof window !== "undefined" ? window.location.pathname : "/",
        typeof window !== "undefined" ? window.location.search : "",
      ));
    }
    return { ok: false, status: 401, data: {}, unauthorized: true };
  }

  return {
    ok: response.ok,
    status: response.status,
    data: data && typeof data === "object" ? data : {},
    unauthorized: false,
  };
}

/**
 * The same rule for a raw Response the caller already fetched.
 *
 * Pages that need custom options (an AbortController, a HEAD, a POST body) keep their
 * own fetch and call this to handle the verdict. Returns true when the page should
 * stop what it is doing because the session is gone.
 */
export function handleUnauthorized(response, redirect, ref = {}) {
  if (!response || response.status !== 401) return false;
  if (ref.current) return true;
  ref.current = true;
  if (typeof redirect === "function") {
    redirect(loginRedirectPath(
      typeof window !== "undefined" ? window.location.pathname : "/",
      typeof window !== "undefined" ? window.location.search : "",
    ));
  }
  return true;
}
