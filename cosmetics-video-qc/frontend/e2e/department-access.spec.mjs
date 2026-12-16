/**
 * Department access and the owner-only Team page, through the real middleware.
 *
 * Department access is switched on in the fake provider. Each test signs in as one
 * account through the real /login page; page data comes from route mocks.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { E2E_DEPARTMENT_USERS, E2E_PASSWORD } from "./support/fakeSupabase.mjs";

test.use({ storageState: { cookies: [], origins: [] } });

const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
];

async function signIn(page, who) {
  await installApiMocks(page);
  await page.route(/\/api\/activity\/heartbeat$/, (route) => route.fulfill(json({ recorded: true })));
  await page.goto("/login");
  await page.locator("#login-email").waitFor();
  await page.waitForFunction(() => Boolean(document.querySelector("#login-email")?._valueTracker));
  await page.locator("#login-email").fill(E2E_DEPARTMENT_USERS[who].email);
  await page.locator("#login-password").fill(E2E_PASSWORD);
  await page.getByTestId("login-submit").click();
  await page.waitForURL((url) => url.pathname !== "/login", { timeout: 30_000 });
}

async function links(page) {
  return (await page.locator(".sidebar nav a").allInnerTexts()).map((text) => text.trim());
}

async function expectRedirect(page, path, to) {
  const response = await page.request.get(path, { maxRedirects: 0 });
  expect(response.status(), path).toBe(307);
  expect(new URL(response.headers().location, "http://x").pathname, path).toBe(to);
}

async function expectForbidden(page, path, options = {}) {
  const response = await page.request.fetch(path, { maxRedirects: 0, ...options });
  expect(response.status(), path).toBe(403);
}

async function shots(page, testInfo, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(250);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${name} overflows at ${viewport.width}px`).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${viewport.width}.png`), fullPage: true });
  }
  await page.setViewportSize(VIEWPORTS[0]);
}

test.describe("Digital Marketing", () => {
  test("sees its own pages and nothing else", async ({ page }) => {
    await signIn(page, "marketing");
    expect(await links(page)).toEqual(["Dashboard", "Analyzer", "Trends", "Competitor Intel", "Settings"]);
    await expectRedirect(page, "/product-intel", "/");
    await expectRedirect(page, "/team", "/");
    for (const path of [
      "/api/product-intel/overview", "/api/product-intel/dashboard",
      "/api/settings/keys", "/api/settings/costs", "/api/settings/competitors",
      "/api/team/users", "/api/team/time?from=2026-12-01&to=2026-12-02",
    ]) await expectForbidden(page, path);
  });

  test("dashboard has the marketing sections and no Product Intel section", async ({ page }, testInfo) => {
    const productCalls = [];
    page.on("request", (request) => {
      if (request.url().includes("/api/product-intel")) productCalls.push(request.url());
    });
    await signIn(page, "marketing");
    await page.goto("/");
    await expect(page.getByTestId("forecast-card")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recent Video Quality Reports" })).toBeVisible();
    await expect(page.locator('[data-testid^="pi-dashboard"]')).toHaveCount(0);
    expect(productCalls).toEqual([]);
    await testInfo.attach("dashboard", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("settings shows three tabs and saves without cost fields", async ({ page }, testInfo) => {
    const posted = [];
    const adminCalls = [];
    page.on("request", (request) => {
      if (/\/api\/settings\/(costs|competitors|keys)/.test(request.url())) adminCalls.push(request.url());
    });
    await signIn(page, "marketing");
    await page.route(/\/api\/settings(\?.*)?$/, (route) => {
      if (route.request().method() === "POST") {
        posted.push(route.request().postDataJSON());
        return route.fulfill(json({ success: true }));
      }
      return route.fulfill(json({ brand: {}, platforms: {} }));
    });
    await page.goto("/settings");
    await expect(page.getByRole("button", { name: "Brand Safety Rules" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Platform Thresholds" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Trends Sources" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Cost & Budget/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /API Keys/ })).toHaveCount(0);
    await expect(page.getByTestId("settings-load-error")).toHaveCount(0);

    // The five-click unlock of the API Keys tab must not work for this department.
    for (let i = 0; i < 5; i += 1) await page.getByTestId("system-status-label").click();
    await expect(page.getByRole("button", { name: /API Keys/ })).toHaveCount(0);
    await expect(page.getByText("Admin Mode Unlocked")).toHaveCount(0);

    await page.getByRole("button", { name: /Save/ }).click();
    await expect.poll(() => posted.length).toBe(1);
    expect(Object.keys(posted[0]).sort()).toEqual(["brand", "platforms"]);
    expect(adminCalls).toEqual([]);
    await shots(page, testInfo, "marketing-settings");
  });

  test("the server refuses a cost change sent by hand", async ({ page }) => {
    await signIn(page, "marketing");
    await expectForbidden(page, "/api/settings", { method: "POST", data: { cost: { dailySpendCap: 999 } } });
  });
});

test.describe("Purchasing", () => {
  test("sees Dashboard and Product Intel only", async ({ page }) => {
    await signIn(page, "purchasing");
    expect(await links(page)).toEqual(["Dashboard", "Product Intel"]);
    for (const path of ["/analyzer", "/trends", "/competitors", "/competitors/reports", "/settings", "/team"]) {
      await expectRedirect(page, path, "/");
    }
    for (const path of [
      "/api/analyze/history", "/api/trends/items", "/api/competitors", "/api/dashboard",
      "/api/settings", "/api/prediction/calibration", "/api/team/users",
    ]) await expectForbidden(page, path);
    await expectForbidden(page, "/api/what-if", { method: "POST", data: {} });
  });

  test("dashboard is the Product Intel section only and never asks for marketing data", async ({ page }, testInfo) => {
    const marketingCalls = [];
    page.on("request", (request) => {
      if (/\/api\/(dashboard|competitors|analyze)/.test(request.url())) marketingCalls.push(request.url());
    });
    await signIn(page, "purchasing");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Product Intelligence Dashboard" })).toBeVisible();
    await expect(page.getByTestId("forecast-card")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Analyze Video/ })).toHaveCount(0);
    expect(marketingCalls).toEqual([]);
    await testInfo.attach("dashboard", { body: await page.screenshot(), contentType: "image/png" });
  });

  test("typing a forbidden address in the browser lands on the dashboard", async ({ page }) => {
    await signIn(page, "purchasing");
    await page.goto("/competitors");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: "Product Intelligence Dashboard" })).toBeVisible();
  });
});

test.describe("no department", () => {
  test("lands on the no-access page, gets nothing from the API, and can sign out", async ({ page }, testInfo) => {
    const errors = watchErrors(page);
    await signIn(page, "none");
    await expect(page).toHaveURL(/\/no-access$/);
    await expect(page.getByRole("heading", { name: "No access yet" })).toBeVisible();
    await assertNoErrors(errors, "the no-access page");
    for (const path of ["/api/dashboard", "/api/competitors", "/api/product-intel/overview", "/api/settings"]) {
      await expectForbidden(page, path);
    }
    await expectRedirect(page, "/settings", "/no-access");
    await shots(page, testInfo, "no-access");
    await page.getByRole("button", { name: "Sign out" }).last().click();
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe("a forged access header", () => {
  test("does not make anybody the owner", async ({ page }) => {
    await signIn(page, "purchasing");
    const headers = { "x-app-access": JSON.stringify({ owner: true, department: "it", enforced: false }) };
    await expectForbidden(page, "/api/team/users", { headers });
    await expectForbidden(page, "/api/competitors", { headers });
  });
});

const PEOPLE = [
  { id: "a0000000-0000-4000-8000-000000000001", email: "owner@media.cosmetics.lk", department: null, status: "active", owner: true },
  { id: "a0000000-0000-4000-8000-000000000002", email: "nimal@media.cosmetics.lk", department: "marketing", status: "active", owner: false },
  { id: "a0000000-0000-4000-8000-000000000003", email: "a.very.long.purchasing.department.address@media.cosmetics.lk", department: null, status: "invited", owner: false },
  { id: "a0000000-0000-4000-8000-000000000004", email: "sahan@media.cosmetics.lk", department: "it", status: "blocked", owner: false },
];

async function mockTeam(page, calls) {
  await page.route(/\/api\/team\/users$/, (route) => {
    if (route.request().method() === "POST") {
      calls.push(["invite", route.request().postDataJSON()]);
      return route.fulfill(json({ success: true }));
    }
    return route.fulfill(json({ users: PEOPLE, enabled: false }));
  });
  await page.route(/\/api\/team\/users\/[^/]+$/, (route) => {
    calls.push(["patch", route.request().postDataJSON()]);
    return route.fulfill(json({ success: true }));
  });
  await page.route(/\/api\/team\/access$/, (route) => {
    calls.push(["switch", route.request().postDataJSON()]);
    return route.fulfill(json({ success: true }));
  });
}

test.describe("owner", () => {
  test("sees every page plus Team", async ({ page }) => {
    await signIn(page, "owner");
    expect(await links(page)).toEqual(["Dashboard", "Analyzer", "Trends", "Competitor Intel", "Product Intel", "Settings", "Team"]);
  });

  test("invites, changes a department, blocks, re-enables, resends and flips the switch", async ({ page }, testInfo) => {
    const calls = [];
    await signIn(page, "owner");
    await mockTeam(page, calls);
    // Leave the Dashboard first: its in-flight requests are not this page's errors.
    await page.goto("about:blank");
    const errors = watchErrors(page);
    await page.goto("/team");
    await expect(page.getByTestId("team-user")).toHaveCount(4);
    await expect(page.getByText("Owner · full access")).toBeVisible();
    await shots(page, testInfo, "team-users");

    await page.getByTestId("team-add").click();
    await page.getByLabel("Email address").fill("new@media.cosmetics.lk");
    await page.getByLabel("Department", { exact: true }).selectOption("purchasing");
    await page.getByRole("button", { name: "Send invite", exact: true }).click();
    await expect(page.getByTestId("team-message")).toContainText("Invite sent to new@media.cosmetics.lk");

    await page.getByLabel("Department for nimal@media.cosmetics.lk").selectOption("purchasing");
    await expect(page.getByTestId("team-message")).toContainText("Department saved");

    const nimal = page.locator('[data-email="nimal@media.cosmetics.lk"]');
    await nimal.getByRole("button", { name: "Block" }).click();
    expect(calls.some(([, body]) => body.action === "block")).toBe(false);
    await nimal.getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByTestId("team-message")).toContainText("is blocked");

    await page.locator('[data-email="sahan@media.cosmetics.lk"]').getByRole("button", { name: "Re-enable" }).click();
    await expect(page.getByTestId("team-message")).toContainText("can sign in again");
    await page.getByRole("button", { name: "Resend invite" }).click();
    await expect(page.getByTestId("team-message")).toContainText("Invite sent again");

    await page.getByTestId("team-switch").click();
    await expect(page.getByTestId("team-confirm")).toContainText("1 person has no department yet");
    await page.getByTestId("team-confirm").getByRole("button", { name: "Confirm" }).click();
    await expect(page.getByTestId("team-message")).toContainText("Department access is on");

    expect(calls).toEqual([
      ["invite", { email: "new@media.cosmetics.lk", department: "purchasing" }],
      ["patch", { action: "department", department: "purchasing" }],
      ["patch", { action: "block" }],
      ["patch", { action: "unblock" }],
      ["patch", { action: "resend" }],
      ["switch", { enabled: true }],
    ]);
    await assertNoErrors(errors, "the Team page");
  });

  test("a failed load shows the error with a retry", async ({ page }) => {
    await signIn(page, "owner");
    let fail = true;
    await page.route(/\/api\/team\/users$/, (route) => route.fulfill(
      fail ? json({ error: "Internal server error" }, 500) : json({ users: PEOPLE, enabled: true }),
    ));
    await page.goto("/team");
    await expect(page.getByTestId("team-users-error")).toBeVisible();
    fail = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("team-switch-state")).toHaveText("Department access is on");
  });

  test("time report: rows and totals, download link, empty and error states", async ({ page }, testInfo) => {
    await signIn(page, "owner");
    await mockTeam(page, []);
    let reply = json({
      rows: [
        { day: "2026-12-17", email: "nimal@media.cosmetics.lk", department: "Digital Marketing", minutes: 439, firstSeen: "8:52 AM", lastSeen: "5:31 PM" },
        { day: "2026-12-16", email: "nimal@media.cosmetics.lk", department: "Digital Marketing", minutes: 61, firstSeen: "9:10 AM", lastSeen: "10:11 AM" },
        { day: "2026-12-16", email: "a.very.long.purchasing.department.address@media.cosmetics.lk", department: "Purchasing", minutes: 25, firstSeen: "2:00 PM", lastSeen: "2:25 PM" },
      ],
    });
    await page.route(/\/api\/team\/time\?/, (route) => route.fulfill(reply));
    await page.goto("/team");
    await page.getByRole("tab", { name: "Time report" }).click();
    await expect(page.getByTestId("time-row")).toHaveCount(3);
    await expect(page.getByTestId("time-total").first()).toContainText("8h 20m");
    await expect(page.getByTestId("time-total").first()).toContainText("2 days");
    await expect(page.getByTestId("time-download")).toHaveAttribute("href", /\/api\/team\/time\?from=.+&to=.+&format=csv/);
    await shots(page, testInfo, "team-time");

    reply = json({ rows: [] });
    await page.getByTestId("time-from").fill("2026-11-01");
    await expect(page.getByTestId("time-empty")).toBeVisible();
    await expect(page.getByTestId("time-download")).toHaveCount(0);

    reply = json({ error: "Internal server error" }, 500);
    await page.getByTestId("time-from").fill("2026-11-02");
    await expect(page.getByTestId("time-error")).toBeVisible();
    reply = json({ rows: [] });
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("time-empty")).toBeVisible();
  });
});
