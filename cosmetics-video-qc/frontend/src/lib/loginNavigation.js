/**
 * Login submit safety.
 *
 * A successful `signInWithPassword` keeps the button disabled until the
 * redirect unmounts the page. If navigation never happens (a stuck router, a
 * lost network response, a blocked redirect), the button must not stay
 * disabled forever. This timeout re-enables it with a clear message.
 */
export const LOGIN_NAVIGATION_TIMEOUT_MS = 15_000;
export const LOGIN_NAVIGATION_TIMEOUT_MESSAGE =
  "Sign-in is taking longer than expected. The page has not changed after 15 seconds, so the button is enabled again. You can retry.";
