/**
 * G7d — login/sign-out navigation must survive the session-cookie race.
 *
 * A client-router transition issued right after @supabase/ssr writes the cookie
 * can be served from the cached router tree, so the middleware still sees the
 * old session and bounces back to /login. These tests exercise the real auth
 * path against the local fake GoTrue provider and the production bundle
 * (`PLAYWRIGHT_PROD=1`), where the race is visible.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";
import { E2E_USER } from "./support/fakeSupabase.mjs";

test.use({ storageState: { cookies: [], origins: [] } });

const SIGN_IN_TIMEOUT_MS = 3_000;

/** Wait until React has hydrated the controlled login inputs. */
async function waitForLoginHydration(page) {
  await page.locator("#login-email").waitFor({ state: "visible" });
  await page.waitForFunction(
    () => Boolean(document.querySelector("#login-email")?._valueTracker),
    null,
    { timeout: 10_000 },
  );
}

async function openLogin(page) {
  await installApiMocks(page);
  await page.goto("/login?next=%2Fcompetitors");
  await waitForLoginHydration(page);
}

async function signInFromLogin(page, targetPath = "/competitors") {
  await waitForLoginHydration(page);
  await page.locator("#login-email").fill(E2E_USER.email);
  await page.locator("#login-password").fill("e2e-password");

  const started = Date.now();
  await page.getByTestId("login-submit").click();
  await page.waitForURL((url) => url.pathname === targetPath, { timeout: SIGN_IN_TIMEOUT_MS });
  return Date.now() - started;
}

/**
 * Hold a request the page is waiting on (the sign-out call, for example).
 * Unlike a held navigation this leaves the renderer interactive, so the
 * "Signing out…" state can be inspected and screenshotted.
 */
function holdRequest(page, pattern) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  page.route(pattern, async (route) => {
    await gate;
    return route.continue();
  });
  return release;
}

test("sign-in reaches the dashboard, sign-out returns to login, and signing in again works", async ({ page }) => {
  await openLogin(page);

  const signInMs = await signInFromLogin(page);
  expect(signInMs).toBeLessThan(SIGN_IN_TIMEOUT_MS);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

  const signOutStarted = Date.now();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: SIGN_IN_TIMEOUT_MS });
  expect(Date.now() - signOutStarted).toBeLessThan(SIGN_IN_TIMEOUT_MS);
  await expect(page.locator("#login-email")).toBeVisible();

  const againMs = await signInFromLogin(page, "/");
  expect(againMs).toBeLessThan(SIGN_IN_TIMEOUT_MS);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
});

test("the login page and the signing-out state render at three sizes", async ({ page }) => {
  await openLogin(page);
  await signInFromLogin(page);

  const release = holdRequest(page, /\/auth\/v1\/logout(\?.*)?$/);
  try {
    // The click returns while the logout request is held, so the sidebar keeps
    // showing "Signing out…" instead of unloading the document.
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("button", { name: /Signing out/ })).toBeVisible();
    await shotAtAllViewports(page, "g7d", "signing-out");
  } finally {
    release();
  }

  await page.waitForURL((url) => url.pathname === "/login", { timeout: 5_000 });
  await waitForLoginHydration(page);
  await shotAtAllViewports(page, "g7d", "login-page");
});

test("the 15 second backup message appears when navigation is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    window.__qcBlockNavigation = (target) => {
      window.__blockedNavigationTarget = target;
    };
  });
  await openLogin(page);

  await page.locator("#login-email").fill(E2E_USER.email);
  await page.locator("#login-password").fill("e2e-password");
  await page.getByTestId("login-submit").click();

  await expect(page.getByTestId("login-submit")).toBeDisabled();
  await expect(page.locator('p[role="alert"]')).toContainText("15 seconds", { timeout: 17_000 });
  await expect(page.locator('p[role="alert"]')).toContainText(/reload/i);
  await expect(page.locator('p[role="alert"]')).toContainText(/safe/i);
  await expect(page.getByTestId("login-submit")).toBeEnabled();
  expect(await page.evaluate(() => window.__blockedNavigationTarget)).toBe("/competitors");
});
