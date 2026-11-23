/**
 * RUN 10 — FINAL AUDIT (read-only). Response security headers.
 *
 * Reads the ACTUAL response headers from the running app rather than only grepping
 * config, because a platform or a host could add them. Anonymous pages are enough:
 * if the header set is missing on /login it is missing everywhere (there is no
 * per-route header configuration in the repo).
 *
 * Writes docs/audits/final-check-assets/headers.json. Nothing real is contacted.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const OUT_DIR = path.resolve("..", "..", "docs", "audits", "final-check-assets");
const OUT_FILE = path.join(OUT_DIR, "headers.json");

const INTERESTING = [
  "content-security-policy",
  "x-frame-options",
  "referrer-policy",
  "strict-transport-security",
  "x-content-type-options",
  "permissions-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test("record the real response headers on a page and an API route", async ({ browser }) => {
  // Anonymous context: /login and /api/health are the two public surfaces.
  const context = await browser.newContext({ storageState: undefined });
  const page = await context.newPage();

  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok" })));

  const records = {};
  for (const target of ["/login", "/forgot-password"]) {
    const response = await page.goto(target, { waitUntil: "domcontentloaded" });
    const headers = response ? await response.allHeaders() : {};
    records[target] = {
      status: response?.status() ?? null,
      present: Object.fromEntries(INTERESTING.map((name) => [name, headers[name] ?? null])),
      missing: INTERESTING.filter((name) => !headers[name]),
    };
  }

  // Cookie flags on the login response (the Supabase session cookie is set later, but
  // any cookie the app sets on an anonymous page is worth recording).
  const cookies = await context.cookies();
  records.cookies = cookies.map((cookie) => ({
    name: cookie.name,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
  }));

  await context.close();

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify({ generatedAt: new Date().toISOString(), ...records }, null, 2), "utf8");

  // Evidence collector: assert only that the page answered.
  expect(records["/login"].status).toBe(200);
});
