/**
 * Login and sign-out navigation.
 *
 * @supabase/ssr writes the session cookie in the browser. A client-router
 * transition issued in the same tick can race that write (and reuse a cached
 * RSC entry), so the middleware still sees the old session and bounces the
 * user back to /login. A hard navigation stops the race: the browser makes a
 * fresh document request with the new cookie and drops the cached router tree.
 *
 * The timeout is only a backup: if navigation is blocked, the button must not
 * stay disabled forever.
 */
import { safeNextPath } from "./supabaseAuthMiddleware";

export const LOGIN_NAVIGATION_TIMEOUT_MS = 15_000;
export const LOGIN_NAVIGATION_TIMEOUT_MESSAGE =
  "Sign-in is taking longer than expected. The page has not changed after 15 seconds. Reloading the page is safe, or you can click Sign in again.";

/** The post-login path, collapsed to "/" unless it is a safe same-origin path. */
export function loginTargetPath(nextValue) {
  return safeNextPath(nextValue);
}

/** Read the ?next= value from a URLSearchParams string without trusting it. */
export function loginTargetFromSearch(search) {
  const params = new URLSearchParams(search || "");
  return loginTargetPath(params.get("next"));
}

/**
 * Leave the current document instead of asking the client router to render the
 * next page. Returns the target so callers/tests can see what was requested.
 */
export function navigateHard(path, location = globalThis.location) {
  const target = typeof path === "string" && path ? path : "/";
  // A held top-level navigation freezes the renderer, so the backup-timeout
  // test cannot observe the page while a real navigation is pending. This
  // hook keeps the document alive and is never defined in production.
  const blockForTest = globalThis.__qcBlockNavigation;
  if (typeof blockForTest === "function") {
    blockForTest(target);
    return target;
  }
  if (location && typeof location.assign === "function") {
    location.assign(target);
  }
  return target;
}
