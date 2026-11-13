import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isCredentialSignInError,
  isNetworkSignInError,
  SIGN_IN_MESSAGES,
  signInErrorMessage,
} from "../src/lib/loginErrors.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("wrong credentials get the credentials message", () => {
  const error = { name: "AuthApiError", status: 400, message: "Invalid login credentials" };
  assert.equal(isCredentialSignInError(error), true);
  assert.equal(isNetworkSignInError(error), false);
  assert.equal(signInErrorMessage(error), "Invalid email or password");
});

test("network failures get a distinct network message", () => {
  for (const error of [
    { name: "AuthRetryableFetchError", status: 0, message: "Failed to fetch" },
    { name: "TypeError", message: "fetch failed" },
    { message: "Network request failed" },
    { message: "The operation timed out" },
  ]) {
    assert.equal(isNetworkSignInError(error), true, JSON.stringify(error));
    assert.equal(signInErrorMessage(error), SIGN_IN_MESSAGES.network);
  }
});

test("an unknown sign-in failure is generic, never a password claim", () => {
  assert.equal(signInErrorMessage({ status: 500, message: "Internal error" }), SIGN_IN_MESSAGES.generic);
  assert.equal(signInErrorMessage(null), SIGN_IN_MESSAGES.generic);
});

test("the login page keeps loading on success and blocks double submits", () => {
  const source = fs.readFileSync(
    path.join(HERE, "..", "src", "app", "login", "page.jsx"),
    "utf8",
  );
  assert.match(source, /submittingRef\.current/);
  assert.match(source, /signInErrorMessage/);
  assert.match(source, /data-testid="login-submit"/);
  assert.match(source, /disabled=\{loading\}/);
  assert.match(source, /navigateHard\(/);
  assert.doesNotMatch(source, /router\.(replace|refresh)\(/);
  // The old bug was a finally block that always reset loading after replace().
  assert.doesNotMatch(source, /finally\s*\{\s*setLoading\(false\)/s);
  // Loading is only reset on the failure paths, never after a successful sign-in.
  assert.match(source, /setError\(signInErrorMessage\(signInError\)\);\s*setLoading\(false\)/s);
  assert.match(source, /catch \(err\) \{\s*setError\(signInErrorMessage\(err\)\);\s*setLoading\(false\)/s);
});
