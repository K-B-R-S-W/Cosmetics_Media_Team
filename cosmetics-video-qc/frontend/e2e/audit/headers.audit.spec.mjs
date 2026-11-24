/**
 * RUN 14 — do the security headers actually ship, and is the CSP observable?
 *
 * next.config.mjs declares eight headers. F-23 is listed as fixed, so this asserts
 * the REAL response (no mocks) on a public page. It also records whether the CSP
 * carries a report endpoint: a Report-Only policy with no report-to/report-uri
 * collects nothing, so it cannot be the evidence used to decide "now enforce it".
 *
 * Control: /auth/confirm must carry its own stricter Referrer-Policy
 * (no-referrer, set in middleware) while every other page carries
 * strict-origin-when-cross-origin. If both pages showed the same value, the
 * assertion would not be testing middleware at all.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

const OUT = path.resolve(process.cwd(), "..", "..", "docs", "audits", "final-check-2-assets", "headers.json");

const REQUIRED = [
  "content-security-policy-report-only",
  "x-frame-options",
  "referrer-policy",
  "strict-transport-security",
  "x-content-type-options",
  "permissions-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
];

async function headersOf(page, url) {
  const response = await page.goto(url);
  expect(response, `no response for ${url}`).not.toBeNull();
  return { url, status: response.status(), headers: response.headers() };
}

test.describe("RUN 14 / real security headers", () => {
  // RUN 15 / F2-07 CHANGED THIS: the RUN 14 assertion was "no collector, so the policy
  // collects nothing". A report-uri + report-to now point at /api/csp-report, so the
  // meaningful check is that a collector IS advertised while the policy stays
  // Report-Only. The live coverage is e2e/csp-report-f207.spec.mjs.
  test("a public page carries all eight headers and advertises the CSP collector", async ({ page }) => {
    const login = await headersOf(page, "/login");
    const missing = REQUIRED.filter((name) => !(name in login.headers));
    expect(missing, `missing headers: ${missing.join(", ")}`).toEqual([]);

    const csp = login.headers["content-security-policy-report-only"] || "";
    expect(csp).toContain("frame-ancestors 'none'");
    const hasCollector = /report-uri\s+\/api\/csp-report/i.test(csp);
    // Still report-only: this finding did not flip the policy to enforcing.
    expect(login.headers["content-security-policy"]).toBeFalsy();

    const confirm = await headersOf(page, "/auth/confirm");
    fs.writeFileSync(OUT, JSON.stringify({
      login: { status: login.status, headers: login.headers },
      authConfirmReferrerPolicy: confirm.headers["referrer-policy"] || null,
      cspHasReportCollector: hasCollector,
      csp,
    }, null, 2));

    expect(hasCollector, "the Report-Only policy must name its collector").toBe(true);
  });

  test("control: /auth/confirm overrides Referrer-Policy, every other page does not", async ({ page }) => {
    const login = await headersOf(page, "/login");
    const confirm = await headersOf(page, "/auth/confirm");

    expect(login.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(confirm.headers["referrer-policy"]).toBe("no-referrer");
  });
});
