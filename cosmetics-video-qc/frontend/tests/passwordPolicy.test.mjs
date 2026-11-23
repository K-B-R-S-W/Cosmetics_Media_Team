import test from "node:test";
import assert from "node:assert/strict";

import {
  MIN_PASSWORD_LENGTH,
  PASSWORD_MESSAGES,
  passwordErrorMessage,
  passwordIsValid,
  passwordIssues,
  passwordRuleStates,
} from "../src/lib/passwordPolicy.js";

const EMAIL = "media@cosmetics.lk";
const GOOD = "analyser-glow-26";

test("R9 password policy accepts a long, mixed, matching password", () => {
  assert.equal(MIN_PASSWORD_LENGTH, 10);
  assert.deepEqual(passwordIssues({ password: GOOD, confirm: GOOD, email: EMAIL }), []);
  assert.equal(passwordIsValid({ password: GOOD, confirm: GOOD, email: EMAIL }), true);
  assert.equal(passwordErrorMessage({ password: GOOD, confirm: GOOD, email: EMAIL }), null);
});

test("R9 password policy rejects each rule with its own message", () => {
  const cases = [
    {
      name: "shorter than 10 characters",
      input: { password: "abcdefghi", confirm: "abcdefghi", email: EMAIL },
      code: "too_short",
      message: PASSWORD_MESSAGES.tooShort,
    },
    {
      name: "exactly ten characters is allowed",
      input: { password: "abcdefghij", confirm: "abcdefghij", email: EMAIL },
      code: null,
      message: null,
    },
    {
      name: "same as the email, ignoring case and spaces",
      input: { password: " Media@Cosmetics.LK ", confirm: " Media@Cosmetics.LK ", email: EMAIL },
      code: "same_as_email",
      message: PASSWORD_MESSAGES.sameAsEmail,
    },
    {
      name: "digits only",
      input: { password: "1234567890", confirm: "1234567890", email: EMAIL },
      code: "digits_only",
      message: PASSWORD_MESSAGES.digitsOnly,
    },
    {
      name: "confirmation does not match",
      input: { password: GOOD, confirm: `${GOOD}x`, email: EMAIL },
      code: "mismatch",
      message: PASSWORD_MESSAGES.mismatch,
    },
    {
      name: "a mixed password with digits is allowed",
      input: { password: "glow2026serum", confirm: "glow2026serum", email: EMAIL },
      code: null,
      message: null,
    },
  ];

  for (const item of cases) {
    const issues = passwordIssues(item.input);
    if (item.code) {
      assert.equal(issues[0]?.code, item.code, item.name);
      assert.equal(issues[0]?.message, item.message, item.name);
    } else {
      assert.deepEqual(issues, [], item.name);
    }
  }
});

test("R9 the email rule is skipped while the account email is still unknown", () => {
  assert.deepEqual(passwordIssues({ password: "media@cosmetics.lk", confirm: "media@cosmetics.lk" }), []);
});

test("R9 live rule states flip as the fields are filled", () => {
  const empty = passwordRuleStates({ password: "", confirm: "", email: EMAIL });
  const byId = Object.fromEntries(empty.map((rule) => [rule.id, rule.met]));
  assert.deepEqual(byId, {
    length: false,
    "not-email": true,
    "not-digits": false,
    match: false,
  });

  const good = passwordRuleStates({ password: GOOD, confirm: GOOD, email: EMAIL });
  assert.deepEqual(good.map((rule) => rule.met), [true, true, true, true]);
  assert.deepEqual(
    good.map((rule) => rule.label),
    [
      "At least 10 characters",
      "Not the same as your email",
      "Not only numbers",
      "Both passwords match",
    ],
  );

  const digits = passwordRuleStates({ password: "1234567890", confirm: "1234567890", email: EMAIL });
  assert.equal(digits.find((rule) => rule.id === "not-digits").met, false);
});
