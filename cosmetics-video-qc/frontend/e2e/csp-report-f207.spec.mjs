/**
 * RUN 15 / F2-07: the report-only CSP must actually report somewhere.
 *
 * The policy shipped as `Content-Security-Policy-Report-Only` with no
 * `report-to` / `report-uri`, so every violation was discarded by the browser and the
 * "flip it to enforcing once the report is clean" plan had no report to read.
 *
 * The collector stores nothing: it logs one structured line and answers 204. Browsers
 * POST these without cookies, so the route is deliberately reachable without a session
 * (exactly like /api/health); it is capped, POST-only, and never echoes anything back.
 */
import { test, expect } from "@playwright/test";

const SAMPLE = {
  "csp-report": {
    "document-uri": "https://cosmetics.example/settings",
    "violated-directive": "script-src-elem",
    "blocked-uri": "https://evil.example/x.js",
    "effective-directive": "script-src-elem",
  },
};

test.describe("RUN 15 / F2-07 CSP collector", () => {
  test("the policy advertises a report endpoint", async ({ request }) => {
    const response = await request.get("/login");
    const csp = response.headers()["content-security-policy-report-only"] || "";

    expect(csp).toContain("report-uri /api/csp-report");
    // The policy stays report-only on purpose; this finding does not flip it.
    expect(response.headers()["content-security-policy"]).toBeFalsy();
  });

  test("a violation report is accepted with 204", async ({ request }) => {
    const response = await request.post("/api/csp-report", { data: SAMPLE });
    expect(response.status()).toBe(204);
    // Nothing is echoed and nothing is stored.
    expect(await response.text()).toBe("");
  });

  test("an oversized report is rejected, not buffered", async ({ request }) => {
    const big = { ...SAMPLE, pad: "x".repeat(20_000) };
    const response = await request.post("/api/csp-report", { data: big });
    expect([413, 400]).toContain(response.status());
  });

  test("the endpoint is POST-only", async ({ request }) => {
    const response = await request.get("/api/csp-report");
    expect(response.status()).toBe(405);
  });

  test("control: the other seven headers are unchanged", async ({ request }) => {
    const headers = (await request.get("/login")).headers();
    for (const name of [
      "x-frame-options", "referrer-policy", "strict-transport-security",
      "x-content-type-options", "permissions-policy",
      "cross-origin-opener-policy", "cross-origin-resource-policy",
    ]) {
      expect(headers[name], `${name} is missing`).toBeTruthy();
    }
    expect(headers["x-frame-options"]).toBe("DENY");
  });
});
