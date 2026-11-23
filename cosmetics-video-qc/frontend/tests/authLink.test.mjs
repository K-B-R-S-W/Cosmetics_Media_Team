import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTH_LINK_MESSAGES,
  CONFIRM_TYPES,
  MAX_TOKEN_HASH_LENGTH,
  confirmLinkFromSearch,
  confirmLinkHeading,
  isExpiredLinkError,
  isReauthenticationError,
  isWeakPasswordError,
  passwordUpdateErrorMessage,
  resetRequestNotice,
  stripTokenHashFromUrl,
  verifyLinkErrorMessage,
} from "../src/lib/authLink.js";

test("R9 the confirm link accepts exactly invite and recovery", () => {
  assert.deepEqual(CONFIRM_TYPES, ["invite", "recovery"]);

  for (const type of ["invite", "recovery"]) {
    const link = confirmLinkFromSearch(`?token_hash=abc123&type=${type}`);
    assert.equal(link.valid, true, type);
    assert.equal(link.type, type);
    assert.equal(link.tokenHash, "abc123");
  }
});

test("R9 the confirm link rejects unsupported types and missing or oversized tokens", () => {
  const badTypes = ["email_change", "magiclink", "signup", "email", "", "INVITE"];
  for (const type of badTypes) {
    const link = confirmLinkFromSearch(`?token_hash=abc123&type=${type}`);
    assert.equal(link.valid, false, type || "(empty)");
  }

  assert.equal(confirmLinkFromSearch("").valid, false);
  assert.equal(confirmLinkFromSearch("?type=invite").valid, false);
  assert.equal(confirmLinkFromSearch("?token_hash=&type=invite").valid, false);
  assert.equal(
    confirmLinkFromSearch(`?token_hash=${"a".repeat(MAX_TOKEN_HASH_LENGTH + 1)}&type=invite`).valid,
    false,
  );
  assert.equal(
    confirmLinkFromSearch(`?token_hash=${"a".repeat(MAX_TOKEN_HASH_LENGTH)}&type=invite`).valid,
    true,
  );
});

test("R9 the heading names the flow", () => {
  assert.equal(
    confirmLinkHeading("invite"),
    "Welcome — set your password to start using the Video Analyzer",
  );
  assert.equal(confirmLinkHeading("recovery"), "Reset your password");
  assert.equal(AUTH_LINK_MESSAGES.invalid, "This link is not valid");
  assert.equal(AUTH_LINK_MESSAGES.expired, "This link has expired or was already used");
});

test("R9 the token_hash is stripped but the rest of the URL is kept", () => {
  assert.equal(
    stripTokenHashFromUrl("https://analyzer.example/auth/confirm?token_hash=SECRET&type=invite#top"),
    "/auth/confirm?type=invite#top",
  );
  assert.equal(
    stripTokenHashFromUrl("http://127.0.0.1:3100/auth/confirm?token_hash=SECRET"),
    "/auth/confirm",
  );
  assert.equal(
    stripTokenHashFromUrl("https://analyzer.example/auth/confirm?type=recovery"),
    "/auth/confirm?type=recovery",
  );
  assert.equal(stripTokenHashFromUrl("not a url"), "/auth/confirm");
});

test("R9 verify errors separate a dead link from a retryable network error", () => {
  assert.equal(verifyLinkErrorMessage(null), AUTH_LINK_MESSAGES.retry);
  assert.equal(
    verifyLinkErrorMessage({ status: 403, code: "otp_expired", message: "Token has expired" }),
    AUTH_LINK_MESSAGES.expired,
  );
  assert.equal(
    verifyLinkErrorMessage({ status: 403, message: "Token has already been used" }),
    AUTH_LINK_MESSAGES.expired,
  );
  assert.equal(
    verifyLinkErrorMessage({ name: "AuthRetryableFetchError", message: "Failed to fetch" }),
    AUTH_LINK_MESSAGES.network,
  );
  assert.equal(
    isExpiredLinkError({ status: 403, message: "Token has expired" }),
    true,
  );
  assert.equal(isExpiredLinkError({ name: "AuthRetryableFetchError", message: "Failed to fetch" }), false);
});

test("R9 updateUser errors get a friendly message and never echo the password", () => {
  assert.equal(
    passwordUpdateErrorMessage({ status: 403, message: "Reauthentication required" }),
    AUTH_LINK_MESSAGES.reauth,
  );
  assert.equal(isReauthenticationError({ status: 403 }), true);
  assert.equal(
    passwordUpdateErrorMessage({ name: "AuthRetryableFetchError", message: "Failed to fetch" }),
    AUTH_LINK_MESSAGES.network,
  );
  assert.equal(
    passwordUpdateErrorMessage({ status: 422, message: "New password should be different from the old password" }),
    "Choose a password that is different from your current one.",
  );
  assert.equal(
    passwordUpdateErrorMessage({ status: 422, message: "Password should be at least 6 characters" }),
    "That password does not meet the password rules. Choose a longer one.",
  );
  assert.equal(isWeakPasswordError({ message: "Password should be at least 6 characters" }), true);
  assert.equal(passwordUpdateErrorMessage({ status: 500, message: "boom" }), AUTH_LINK_MESSAGES.updateFailed);
});

test("R9 the reset request never reveals whether an account exists", () => {
  assert.equal(resetRequestNotice(null), null);
  assert.equal(resetRequestNotice({ status: 400, message: "User not found" }), null);
  assert.equal(resetRequestNotice({ status: 422, message: "invalid email" }), null);
  assert.equal(
    resetRequestNotice({ status: 429, message: "email rate limit exceeded" }),
    "Too many requests. Wait a minute and try again.",
  );
  assert.equal(
    resetRequestNotice({ name: "AuthRetryableFetchError", message: "Failed to fetch" }),
    AUTH_LINK_MESSAGES.network,
  );
});
