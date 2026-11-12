const NETWORK_MESSAGE = "Network error. Check your connection and try again.";
const CREDENTIALS_MESSAGE = "Invalid email or password";
const GENERIC_MESSAGE = "Sign-in failed. Please try again.";

function messageOf(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  return String(
    error.message
      || error.error_description
      || error.error
      || error.code
      || "",
  );
}

export function isNetworkSignInError(error) {
  if (!error) return false;
  const status = Number(error.status);
  if (error.name === "AuthRetryableFetchError") return true;
  if (status === 0) return true;
  return /network|failed to fetch|fetch failed|load failed|timed?\s*out|timeout|offline|econn/i.test(
    messageOf(error),
  );
}

export function isCredentialSignInError(error) {
  if (!error) return false;
  const status = Number(error.status);
  if (status === 400 || status === 401) return true;
  return /invalid login credentials|invalid email or password|invalid_grant|invalid password/i.test(
    messageOf(error),
  );
}

export function signInErrorMessage(error) {
  if (isNetworkSignInError(error)) return NETWORK_MESSAGE;
  if (isCredentialSignInError(error)) return CREDENTIALS_MESSAGE;
  return GENERIC_MESSAGE;
}

export const SIGN_IN_MESSAGES = {
  network: NETWORK_MESSAGE,
  credentials: CREDENTIALS_MESSAGE,
  generic: GENERIC_MESSAGE,
};
