/**
 * A wrong admin key says "Incorrect password", not "Server error".
 * The server answers 403 for a wrong key, 429 when rate limited, 200 when correct.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 820, height: 900 },
  { width: 390, height: 844 },
];

async function open(page, keysHandler) {
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.route("**/api/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await installApiMocks(page);
  await page.route("**/api/settings/competitors", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ competitors: [] }) }));
  await page.route("**/api/health/detail", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "ok" }) }));
  await page.route("**/api/settings/costs", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/api/settings/keys", keysHandler);
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/ }).click();
}

async function submit(page, key) {
  await page.getByPlaceholder("Enter admin password...").fill(key);
  await page.getByRole("button", { name: /Unlock API Keys/ }).click();
}

test("a wrong key shows Incorrect password with the attempts left", async ({ page }) => {
  await open(page, (route) => route.fulfill({
    status: 403, contentType: "application/json",
    body: JSON.stringify({ error: "Admin authorization failed", unlocked: false }),
  }));
  await submit(page, "wrong-password-123");
  await expect(page.getByText(/Incorrect password\. 2 attempt\(s\) remaining/)).toBeVisible();
  await expect(page.getByText("Server error. Please try again.")).toHaveCount(0);
  for (const viewport of WIDTHS) {
    await page.setViewportSize(viewport);
    await page.screenshot({ path: `test-results/screens/admin-unlock/wrong-${viewport.width}.png`, animations: "disabled" });
  }
});

test("a rate-limited key says to wait, and the right key unlocks", async ({ page }) => {
  let calls = 0;
  await open(page, (route) => {
    calls += 1;
    if (calls === 1) {
      return route.fulfill({
        status: 429, headers: { "Retry-After": "45" }, contentType: "application/json",
        body: JSON.stringify({ error: "Too many admin authorization attempts", unlocked: false }),
      });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ unlocked: true }) });
  });
  await submit(page, "some-password-123");
  await expect(page.getByText(/Too many attempts\. Try again in 45 seconds/)).toBeVisible();
  await submit(page, "the-right-password-1");
  await expect(page.getByText("Admin (Unlocked)")).toBeVisible();
});

test("saving provider keys reuses the unlock key: no second admin-key field", async ({ page }) => {
  let savedHeaders = null;
  await open(page, (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      savedHeaders = request.headers();
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    }
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ unlocked: true, gemini: { GEMINI_API_KEY_VIDEO: "" }, acrcloud: {}, rapidapi: { RAPIDAPI_KEY: "" }, youtube: { YOUTUBE_API_KEY: "" }, apify: {} }),
    });
  });
  await submit(page, "the-right-password-1");
  await expect(page.getByText("Admin (Unlocked)")).toBeVisible();
  await expect(page.getByText("ADMIN KEY REQUIRED TO SAVE PROVIDER CHANGES")).toHaveCount(0);
  await expect(page.locator("#settings-admin-key")).toHaveCount(0);
  await page.locator("#settings-key-youtube").fill("AIza-typed-key");
  await page.getByRole("button", { name: /Save Changes/i }).click();
  await expect.poll(() => savedHeaders && savedHeaders["x-admin-key"]).toBe("the-right-password-1");
  await expect(page.getByTestId("settings-save-error")).toHaveCount(0);
  await page.screenshot({ path: "test-results/screens/admin-unlock/no-second-field.png", animations: "disabled" });
});
