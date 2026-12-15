import { BRAND } from "./brand.js";
/**
 * Invite/recovery email links and the errors the auth calls can return.
 *
 * The page only ever accepts the two token types the styled emails send, and
 * it never trusts a redirect target from the URL: success always goes to
 * /analyzer. Tokens are removed from the address bar before anything else.
 */
import { isNetworkSignInError } from "./loginErrors.js";

export const CONFIRM_TYPES = ["invite", "recovery"];
export const MAX_TOKEN_HASH_LENGTH = 512;

export const AUTH_LINK_MESSAGES = {
  invalid: "This link is not valid",
  expired: "This link has expired or was already used",
  network: "Network error. Check your connection and try again.",
  retry: "We could not finish that request. Please try again.",
  reauth: "For your security, please sign in again and retry.",
  updateFailed: "We could not update your password. Please try again.",
  adminInvite: "or ask your administrator to send a new invitation",
};

/**
 * Parse the confirm link. Missing/oversized token hashes and any type other
 * than invite/recovery are rejected without a Supabase call.
 */
export function confirmLinkFromSearch(search) {
  const params = new URLSearchParams(String(search ?? ""));
  const type = String(params.get("type") ?? "");
  const tokenHash = String(params.get("token_hash") ?? "");

  if (!tokenHash || tokenHash.length > MAX_TOKEN_HASH_LENGTH || !CONFIRM_TYPES.includes(type)) {
    return {
      valid: false,
      type: CONFIRM_TYPES.includes(type) ? type : null,
      tokenHash: "",
    };
  }
  return { valid: true, type, tokenHash };
}

/** The heading for a valid link. */
export function confirmLinkHeading(type) {
  return type === "invite"
    ? "Welcome — set your password to start using the Video Analyzer"
    : "Reset your password";
}

export function confirmLinkIntro(type) {
  return type === "invite"
    ? `Your ${BRAND.name} administrator has created a Video Analyzer account for you. Choose your own password to get started.`
    : "Choose a new password for your Video Analyzer account.";
}

/**
 * Remove token_hash from an absolute URL, keeping the other query values and
 * the fragment. Used with history.replaceState so the token never stays in the
 * address bar or in any copied link.
 */
export function stripTokenHashFromUrl(href) {
  try {
    const url = new URL(String(href ?? ""));
    if (!url.searchParams.has("token_hash")) return `${url.pathname}${url.search}${url.hash}`;
    url.searchParams.delete("token_hash");
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/auth/confirm";
  }
}

function messageOf(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  return String(error.message || error.error_description || error.error || error.code || "");
}

function statusOf(error) {
  return Number(error?.status);
}

function isExpiredOrUsedError(error) {
  if (!error) return false;
  const status = statusOf(error);
  const message = messageOf(error);
  if ([400, 401, 403, 404, 410, 422].includes(status)) return true;
  return /expired|already\s*used|invalid|otp|token|flow[_\s-]?state|not\s*found/i.test(message);
}

/** A verifyOtp failure: a dead link, or a network problem the user can retry. */
export function verifyLinkErrorMessage(error) {
  if (isNetworkSignInError(error)) return AUTH_LINK_MESSAGES.network;
  if (error) return AUTH_LINK_MESSAGES.expired;
  return AUTH_LINK_MESSAGES.retry;
}

export function isExpiredLinkError(error) {
  return Boolean(error) && !isNetworkSignInError(error) && isExpiredOrUsedError(error);
}

export function isReauthenticationError(error) {
  if (!error) return false;
  const status = statusOf(error);
  const message = messageOf(error);
  return status === 403
    || /re-?authenticat|aal2|nonce|session\s*not\s*found|refresh\s*token|sign\s*in\s*again|jwt\s*expired/i.test(message);
}

export function isWeakPasswordError(error) {
  if (!error) return false;
  return /password|weak|characters|too\s*short/i.test(messageOf(error));
}

/** A failed updateUser: re-authentication, network, weak server rule or generic retry. */
export function passwordUpdateErrorMessage(error) {
  if (!error) return AUTH_LINK_MESSAGES.updateFailed;
  if (isNetworkSignInError(error)) return AUTH_LINK_MESSAGES.network;
  if (isReauthenticationError(error)) return AUTH_LINK_MESSAGES.reauth;
  const message = messageOf(error);
  if (/must be different|different from the old|same as the old/i.test(message)) {
    return "Choose a password that is different from your current one.";
  }
  if (isWeakPasswordError(error)) return "That password does not meet the password rules. Choose a longer one.";
  return AUTH_LINK_MESSAGES.updateFailed;
}

/** resetPasswordForEmail: only a rate-limit or network problem changes the wording. */
export function resetRequestNotice(error) {
  if (!error) return null;
  if (isNetworkSignInError(error)) return AUTH_LINK_MESSAGES.network;
  const status = statusOf(error);
  const message = messageOf(error);
  if (status === 429 || /rate\s*limit|too many/i.test(message)) {
    return "Too many requests. Wait a minute and try again.";
  }
  return null;
}
