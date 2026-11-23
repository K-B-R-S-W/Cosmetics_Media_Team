/**
 * RUN 11 / F-06: an expired session redirects to /login instead of showing
 * "Authentication required" inline, and polling stops.
 *
 * The dashboard used to treat a 401 like any failed request: it rendered the API's
 * own words in its error panel and kept polling every 8 s. Now one helper decides,
 * the page leaves, and no auth text is ever shown.
 */
import { test, expect } from "@playwright/test";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test("a 401 on the dashboard navigates to /login with a same-origin next path", async ({ page }) => {
  let calls = 0;
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => {
    calls += 1;
    return route.fulfill(json({ error: "Authentication required" }, 401));
  });
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));

  await page.goto("/");

  await page.waitForURL(/\/login(\?|$)/, { timeout: 15_000 });
  const url = new URL(page.url());
  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("next")).toBe("/");

  // The auth text must never have been painted as a data error.
  const body = await page.locator("body").innerText();
  expect(body).not.toContain("Authentication required");
});

test("polling stops after the redirect (no repeated 401s)", async ({ page }) => {
  let calls = 0;
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => {
    calls += 1;
    return route.fulfill(json({ error: "Authentication required" }, 401));
  });
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));

  await page.goto("/");
  await page.waitForURL(/\/login/, { timeout: 15_000 });
  const afterRedirect = calls;

  // Wait past one 8 s interval; a page that kept polling would increase the count.
  await page.waitForTimeout(9000);
  expect(calls).toBe(afterRedirect);
});

test("a 500 is still an inline error, not a sign-out", async ({ page }) => {
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json({ error: "Internal server error", requestId: "audit" }, 500)));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json({ status: "ok", worker: "online", heartbeatFreshness: "fresh" })));

  await page.goto("/");
  await expect(page.getByTestId("dashboard-error")).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/");
  // F-12: the error panel is a live region.
  await expect(page.getByTestId("dashboard-error")).toHaveAttribute("role", "alert");
});
