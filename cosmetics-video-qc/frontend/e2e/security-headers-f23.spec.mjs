/**
 * RUN 11 / F-23: a real response carries the security headers.
 *
 * This is the measurement the run-10 audit did (headers.json recorded all eight
 * missing); now the same pages must show them. Report-only CSP is expected on purpose.
 */
import { test, expect } from "@playwright/test";

const REQUIRED = {
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-content-type-options": "nosniff",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

test("a public page carries the baseline security headers", async ({ page }) => {
  const response = await page.goto("/login", { waitUntil: "domcontentloaded" });
  const headers = await response.allHeaders();

  for (const [name, expected] of Object.entries(REQUIRED)) {
    expect(headers[name], `${name} must be present`).toBeTruthy();
    expect(headers[name]).toBe(expected);
  }

  expect(headers["strict-transport-security"]).toMatch(/max-age=\d+/);
  expect(headers["permissions-policy"]).toMatch(/camera=\(\)/);
  // Report-only on purpose, and it must actually contain a policy.
  expect(headers["content-security-policy-report-only"]).toMatch(/default-src 'self'/);
  expect(headers["content-security-policy-report-only"]).toMatch(/frame-ancestors 'none'/);
});

test("the forgot-password page carries them too", async ({ page }) => {
  const response = await page.goto("/forgot-password", { waitUntil: "domcontentloaded" });
  const headers = await response.allHeaders();
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
});

test("/auth/confirm keeps the stricter no-referrer policy", async ({ page }) => {
  // middleware.js sets this per request for the page whose URL holds the token.
  const response = await page.goto("/auth/confirm", { waitUntil: "domcontentloaded" });
  const headers = await response.allHeaders();
  expect(headers["referrer-policy"]).toBe("no-referrer");
});
