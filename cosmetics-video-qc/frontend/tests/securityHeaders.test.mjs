/**
 * RUN 11 / F-23: the security headers are configured, and the real responses carry them.
 *
 * The run-10 audit measured the actual headers on /login and /forgot-password and found
 * all eight missing. The unit half asserts the configuration; the e2e half reads a real
 * response.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const config = fs.readFileSync(new URL("../next.config.mjs", import.meta.url), "utf8");

test("next.config.mjs defines a headers() block", () => {
  assert.match(config, /async headers\(\)/);
  assert.match(config, /source: "\/:path\*"/);
});

const REQUIRED = [
  "Content-Security-Policy-Report-Only",
  "X-Frame-Options",
  "Referrer-Policy",
  "Strict-Transport-Security",
  "X-Content-Type-Options",
  "Permissions-Policy",
  "Cross-Origin-Opener-Policy",
  "Cross-Origin-Resource-Policy",
];

for (const header of REQUIRED) {
  test(`the configuration sets ${header}`, () => {
    assert.match(config, new RegExp(`key: "${header}"`), `${header} must be configured`);
  });
}

test("the CSP starts in report-only mode (the app uses inline styles)", () => {
  // An enforcing policy would blank the UI; flipping it is a separate change.
  assert.doesNotMatch(config, /key: "Content-Security-Policy"/);
  assert.match(config, /Content-Security-Policy-Report-Only/);
});

test("the CSP does not allow unsafe-eval in the shipped policy", () => {
  const cspBlock = config.slice(
    config.indexOf("Content-Security-Policy-Report-Only"),
    config.indexOf("X-Frame-Options"),
  );
  assert.doesNotMatch(cspBlock, /unsafe-eval/);
});

test("the CSP keeps the storage and Supabase origins the app talks to", () => {
  // The policy is one array joined with "; ", so match inside its connect-src line.
  const connectLine = config
    .split("\n")
    .find((line) => line.includes("connect-src"));
  assert.ok(connectLine, "connect-src must be present");
  assert.match(connectLine, /supabase\.co/);
  assert.match(connectLine, /t3\.storage\.dev/);
});

test("the CSP forbids framing", () => {
  assert.match(config, /frame-ancestors 'none'/);
});
