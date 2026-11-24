/**
 * RUN 9 — invite, recovery, forgot password, change password.
 *
 * Everything runs against the local fake GoTrue provider in
 * e2e/support/fakeSupabase.mjs. The session is created by the real
 * @supabase/ssr browser client, so the middleware and the server helpers see
 * exactly what a normal /login session produces. No storage state is reused:
 * every test that needs a session signs in through /login.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import {
  E2E_PASSWORD,
  E2E_USER,
  E2E_USER_B,
  E2E_INVITE_USER,
  E2E_RECOVERY_USER,
  E2E_SETTINGS_USER,
  E2E_TWO_USER,
  E2E_INVITE_PASSWORD,
  E2E_RECOVERY_OLD_PASSWORD,
  E2E_RECOVERY_NEW_PASSWORD,
  E2E_SETTINGS_OLD_PASSWORD,
  E2E_SETTINGS_NEW_PASSWORD,
  E2E_TWO_OLD_PASSWORD,
  E2E_TWO_NEW_PASSWORD,
  E2E_KEYBOARD_PASSWORD,
} from "./support/fakeSupabase.mjs";

test.use({ storageState: { cookies: [], origins: [] } });
// Token fixtures are one-shot. A retry would replay a used token, so this file
// runs without retries (the whole suite uses workers: 1).
test.describe.configure({ retries: 0 });

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3100";
const SCREENS = "test-results/screens/r9";
const NEUTRAL = "If that email belongs to a team account, a reset link is on its way";
const EXPIRED = "This link has expired or was already used";
const RULES = {
  short: "Use at least 10 characters.",
  digits: "Use more than just numbers.",
  mismatch: "The passwords do not match.",
};

const SETTINGS = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary." },
  platforms: {
    hookWindowSec: 3,
    minSceneChanges: 2,
    targetLufs: "-14.0 LUFS",
    voiceMusicHeadroom: "+6.0 dB",
    tiktokMaxDuration: "60s max",
    reelsMaxDuration: "90s max",
    shortsMaxDuration: "60s max",
  },
  cost: {
    dailySpendCap: 20,
    monthlyBudgetCeiling: 50,
    primaryVisionModel: "g",
    transcriptionProvider: "t",
    fallbackPolicy: "Single key",
  },
  modelRouting: { visionModel: "g", transcribeModel: "t", fallbackPolicy: "Single key", monthlyBudgetEnforced: false },
};

test.beforeAll(() => {
  fs.mkdirSync(SCREENS, { recursive: true });
});

function json(body, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

async function mockAnalyzer(page) {
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (route) => route.fulfill(json({ jobs: [] })));
}

async function mockSettings(page) {
  await page.route(/\/api\/settings$/, (route) => route.fulfill(json(SETTINGS)));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => route.fulfill(json([])));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) => route.fulfill(json({
    todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20,
    budgetReached: false, perVideo: [], total: 0, rows: [],
  })));
}

async function openConfirm(page, token, type = "invite", extra = "") {
  const query = new URLSearchParams({ token_hash: token, type });
  const target = extra ? `${query.toString()}&${extra}` : query.toString();
  return page.goto(`/auth/confirm?${target}`);
}

async function fillPassword(page, password, confirm = password) {
  await page.locator("#confirm-password").fill(password);
  await page.locator("#confirm-password-repeat").fill(confirm);
}

async function submitConfirm(page) {
  await page.getByTestId("confirm-submit").click();
}

async function expectExpiredLink(page) {
  await expect(page.getByRole("heading", { name: EXPIRED })).toBeVisible();
  await expect(page.getByRole("link", { name: "Request a new link" })).toHaveAttribute("href", "/forgot-password");
  await expect(page.getByText(/or ask your administrator to send a new invitation/i)).toBeVisible();
}

async function expectNoTokenInUrl(page) {
  // The token is stripped by a client-side effect (src/app/auth/confirm/page.jsx:227),
  // which runs after hydration. Reading page.url() once raced that effect and failed
  // under load, so this retries until the strip has happened.
  await expect
    .poll(() => new URL(page.url()).searchParams.has("token_hash"), { timeout: 10_000 })
    .toBe(false);
}

function trackAuth(page) {
  const calls = { verify: 0, passwordPut: 0 };
  page.on("request", (request) => {
    const url = request.url();
    if (url.includes("/auth/v1/verify")) calls.verify += 1;
    if (url.includes("/auth/v1/user") && request.method() === "PUT") calls.passwordPut += 1;
  });
  return calls;
}

async function waitForLoginHydration(page) {
  await page.locator("#login-email").waitFor({ state: "visible" });
  await page.waitForFunction(
    () => Boolean(document.querySelector("#login-email")?._valueTracker),
    null,
    { timeout: 10_000 },
  );
}

async function signIn(page, email, password) {
  await page.goto("/login?next=%2Fanalyzer");
  await waitForLoginHydration(page);
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByTestId("login-submit").click();
}

async function signInToAnalyzer(page, email, password) {
  await signIn(page, email, password);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
}

async function signOut(page) {
  await page.getByRole("button", { name: /Sign out/ }).click();
  await page.waitForURL((url) => url.pathname === "/login", { timeout: 30_000 });
}

async function expectWrongPassword(page) {
  await expect(page.locator('p[role="alert"]')).toContainText("Invalid email or password", { timeout: 15_000 });
}

async function shot(page, name) {
  const width = page.viewportSize()?.width || 1440;
  await page.screenshot({ path: `${SCREENS}/${name}-${width}.png`, animations: "disabled" });
}

test("unsupported or missing confirm tokens show the invalid page without a Supabase call", async ({ page }) => {
  const cases = [
    "/auth/confirm?type=invite",
    "/auth/confirm?token_hash=abc123&type=magiclink",
    "/auth/confirm?token_hash=abc123&type=email_change",
    "/auth/confirm?token_hash=abc123&type=signup",
    "/auth/confirm?token_hash=abc123&type=email",
  ];

  for (const target of cases) {
    const calls = trackAuth(page);
    await page.goto(target);
    await expect(page.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
    await page.waitForTimeout(250);
    expect(calls.verify, target).toBe(0);
    await expectNoTokenInUrl(page);
  }
});

test("no verify call happens on page load", async ({ page }) => {
  const calls = trackAuth(page);
  await openConfirm(page, "valid-invite-load", "invite");
  await expect(page.getByRole("heading", { name: /Welcome — set your password to start using the Video Analyzer/ })).toBeVisible();
  await expect(page.locator("#confirm-password")).toBeVisible();
  await page.waitForTimeout(600);
  expect(calls.verify).toBe(0);
  expect(calls.passwordPut).toBe(0);
  await expectNoTokenInUrl(page);
  expect(new URL(page.url()).searchParams.get("type")).toBe("invite");
});

test("forgot password is neutral for known and unknown accounts and names a rate limit", async ({ page }) => {
  const submit = async (email) => {
    await page.goto("/forgot-password");
    await page.locator("#forgot-email").fill(email);
    await page.getByTestId("forgot-submit").click();
    await expect(page.getByTestId("forgot-message")).toContainText(NEUTRAL);
  };

  await submit(E2E_USER.email);
  const known = (await page.getByTestId("forgot-message").innerText()).trim();
  await shot(page, "forgot-password");

  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "forgot-password");

  await submit("nobody@cosmetics.lk");
  const unknown = (await page.getByTestId("forgot-message").innerText()).trim();
  expect(unknown).toBe(known);
  await expect(page.getByText(/not found|no account|does not exist/i)).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await submit("ratelimit@media.cosmetics.lk");
  await expect(page.getByTestId("forgot-message")).toContainText("Too many requests");
});

test("the login page links to the forgot-password page", async ({ page }) => {
  await page.goto("/login");
  await waitForLoginHydration(page);
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await page.waitForURL((url) => url.pathname === "/forgot-password");
  await expect(page.locator("#forgot-email")).toBeVisible();
});

test("access control: the auth pages are public and everything else stays protected", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE_URL });
  const page = await context.newPage();
  try {
    await page.goto("/auth/confirm");
    await expect(page.getByRole("heading", { name: "This link is not valid" })).toBeVisible();
    await page.goto("/forgot-password");
    await expect(page.locator("#forgot-email")).toBeVisible();

    for (const target of ["/analyzer", "/settings", "/history", "/competitors"]) {
      await page.goto(target);
      await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });
      expect(new URL(page.url()).searchParams.get("next")).toBe(target);
    }

    // Dashboard and Analyzer History are protected by the same rule.
    await page.goto("/");
    await page.waitForURL((url) => url.pathname === "/login", { timeout: 15_000 });

    for (const pathname of ["/api/settings", "/api/analyze/active", "/api/dashboard"]) {
      const response = await context.request.get(pathname);
      expect(response.status(), pathname).toBe(401);
      expect(await response.json()).toEqual({ error: "Authentication required" });
    }
  } finally {
    await context.close();
  }
});

test("invite: rules, set password, signed-in Analyzer, then the same link is expired", async ({ page, browser }) => {
  const calls = trackAuth(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openConfirm(page, "valid-invite", "invite");
  await expect(page.getByRole("heading", { name: /Welcome — set your password/ })).toBeVisible();
  await expectNoTokenInUrl(page);
  await shot(page, "invite-page");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "invite-page");
  await page.setViewportSize({ width: 1440, height: 900 });

  await fillPassword(page, "short9", "short9");
  await submitConfirm(page);
  await expect(page.getByTestId("confirm-message")).toContainText(RULES.short);
  expect(calls.verify).toBe(0);

  await fillPassword(page, "1234567890", "1234567890");
  await submitConfirm(page);
  await expect(page.getByTestId("confirm-message")).toContainText(RULES.digits);

  await fillPassword(page, E2E_INVITE_PASSWORD, `${E2E_INVITE_PASSWORD}x`);
  await submitConfirm(page);
  await expect(page.getByTestId("confirm-message")).toContainText(RULES.mismatch);
  expect(calls.verify).toBe(0);

  await fillPassword(page, E2E_INVITE_PASSWORD);
  await submitConfirm(page);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
  expect(calls.verify).toBe(1);
  expect(calls.passwordPut).toBe(1);

  await signOut(page);
  await signIn(page, E2E_INVITE_USER.email, "wrong-password-9");
  await expectWrongPassword(page);
  await signIn(page, E2E_INVITE_USER.email, E2E_INVITE_PASSWORD);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });

  // The exact same token cannot be used twice and must not change the password.
  const second = await browser.newContext({ baseURL: BASE_URL });
  const secondPage = await second.newPage();
  try {
    const secondCalls = trackAuth(secondPage);
    await openConfirm(secondPage, "valid-invite", "invite");
    await fillPassword(secondPage, "another-pass9");
    await submitConfirm(secondPage);
    await expectExpiredLink(secondPage);
    expect(secondCalls.passwordPut).toBe(0);
  } finally {
    await second.close();
  }

  await signOut(page);
  await signIn(page, E2E_INVITE_USER.email, E2E_INVITE_PASSWORD);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
});

test("expired links show the friendly message and never update a password", async ({ page }) => {
  const calls = trackAuth(page);
  await openConfirm(page, "expired", "invite");
  await fillPassword(page, "expired-pass9");
  await submitConfirm(page);
  await expectExpiredLink(page);
  expect(calls.passwordPut).toBe(0);

  await openConfirm(page, "expired", "recovery");
  await fillPassword(page, "expired-pass9");
  await submitConfirm(page);
  await expectExpiredLink(page);
  expect(calls.passwordPut).toBe(0);
});

test("recovery: reset wording, new password works, old password no longer works", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openConfirm(page, "valid-recovery", "recovery");
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await shot(page, "reset-page");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "reset-page");
  await page.setViewportSize({ width: 1440, height: 900 });

  await fillPassword(page, E2E_RECOVERY_NEW_PASSWORD);
  await submitConfirm(page);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
  await signOut(page);

  await signIn(page, E2E_RECOVERY_USER.email, E2E_RECOVERY_OLD_PASSWORD);
  await expectWrongPassword(page);
  await signIn(page, E2E_RECOVERY_USER.email, E2E_RECOVERY_NEW_PASSWORD);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
});

test("a used recovery link shows the expired message and keeps the new password", async ({ page }) => {
  const calls = trackAuth(page);
  await openConfirm(page, "valid-recovery", "recovery");
  await fillPassword(page, "another-pass9");
  await submitConfirm(page);
  await expectExpiredLink(page);
  expect(calls.passwordPut).toBe(0);

  await signIn(page, E2E_RECOVERY_USER.email, E2E_RECOVERY_NEW_PASSWORD);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
});

test("redirect targets in the URL are ignored; success always lands on /analyzer", async ({ page }) => {
  for (const extra of ["next=https%3A%2F%2Fevil.example", "redirect_to=https%3A%2F%2Fevil.example"]) {
    const token = `valid-invite-redirect-${extra.startsWith("next") ? "next" : "redirect"}`;
    await openConfirm(page, token, "invite", extra);
    await fillPassword(page, E2E_INVITE_PASSWORD);
    await submitConfirm(page);
    await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
    expect(new URL(page.url()).origin).toBe(new URL(BASE_URL).origin);
    await signOut(page);
  }
});

test("Settings > Password: weak password rejected, valid password saves without reload, old login stops", async ({ page }) => {
  await mockSettings(page);
  await signInToAnalyzer(page, E2E_SETTINGS_USER.email, E2E_SETTINGS_OLD_PASSWORD);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Password", exact: true }).click();
  await expect(page.getByTestId("password-card")).toBeVisible();

  await page.locator("#settings-new-password").fill("short9");
  await page.locator("#settings-confirm-password").fill("short9");
  await page.getByTestId("password-submit").click();
  await expect(page.getByTestId("password-message")).toContainText(RULES.short);

  await page.locator("#settings-new-password").fill(E2E_SETTINGS_NEW_PASSWORD);
  await page.locator("#settings-confirm-password").fill(E2E_SETTINGS_NEW_PASSWORD);
  await page.getByTestId("password-submit").click();
  await expect(page.getByTestId("password-message")).toHaveText("Password updated.");
  expect(new URL(page.url()).pathname).toBe("/settings");

  await shot(page, "settings-password-card");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "settings-password-card");

  await page.setViewportSize({ width: 1440, height: 900 });
  await signOut(page);
  await signIn(page, E2E_SETTINGS_USER.email, E2E_SETTINGS_OLD_PASSWORD);
  await expectWrongPassword(page);
  await signIn(page, E2E_SETTINGS_USER.email, E2E_SETTINGS_NEW_PASSWORD);
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
});

test("two users: A resets a password while B stays signed in and unaffected", async ({ browser }) => {
  const bContext = await browser.newContext({ baseURL: BASE_URL });
  const aContext = await browser.newContext({ baseURL: BASE_URL });
  try {
    const bPage = await bContext.newPage();
    await mockAnalyzer(bPage);
    await mockSettings(bPage);
    await signInToAnalyzer(bPage, E2E_USER_B.email, E2E_PASSWORD);

    const aPage = await aContext.newPage();
    await openConfirm(aPage, "valid-recovery-two", "recovery");
    await fillPassword(aPage, E2E_TWO_NEW_PASSWORD);
    await submitConfirm(aPage);
    await aPage.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });

    await bPage.waitForTimeout(600);
    await expect(bPage.getByRole("button", { name: /Sign out/ })).toBeVisible();
    await bPage.goto("/settings");
    await expect(bPage).toHaveURL(/\/settings$/);
    await expect(bPage.getByTestId("password-card")).toHaveCount(0);

    await signOut(bPage);
    await signIn(bPage, E2E_USER_B.email, E2E_PASSWORD);
    await bPage.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });

    await signOut(aPage);
    await signIn(aPage, E2E_TWO_USER.email, E2E_TWO_OLD_PASSWORD);
    await expectWrongPassword(aPage);
    await signIn(aPage, E2E_TWO_USER.email, E2E_TWO_NEW_PASSWORD);
    await aPage.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
  } finally {
    await aContext.close();
    await bContext.close();
  }
});

test("layout and accessibility of the invite form at 1920, 1440, 1024 and 390", async ({ page }) => {
  for (const width of [1920, 1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await openConfirm(page, "valid-invite-layout", "invite");
    await expect(page.getByRole("heading", { name: /Welcome — set your password/ })).toBeVisible();

    const overflow = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewport: window.innerWidth,
    }));
    expect(overflow.documentWidth, `${width}px document`).toBeLessThanOrEqual(overflow.viewport + 1);
    expect(overflow.bodyWidth, `${width}px body`).toBeLessThanOrEqual(overflow.viewport + 1);

    await expect(page.getByLabel("New password")).toBeVisible();
    await expect(page.getByLabel("Confirm password")).toBeVisible();

    await fillPassword(page, "short9", "short9");
    await submitConfirm(page);
    const live = page.getByTestId("confirm-message");
    await expect(live).toContainText(RULES.short);
    await expect(page.locator("#confirm-password")).toBeFocused();

    if (width === 1440 || width === 390) await shot(page, "invite-layout");
  }
});

test("keyboard-only completion with Tab and Enter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openConfirm(page, "valid-invite-keyboard", "invite");
  await expect(page.locator("#confirm-password")).toBeFocused();
  await page.keyboard.type(E2E_KEYBOARD_PASSWORD);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator("#confirm-password-repeat")).toBeFocused();
  await page.keyboard.type(E2E_KEYBOARD_PASSWORD);
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === "/analyzer", { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
});

test("the confirm page sends Referrer-Policy: no-referrer", async ({ page }) => {
  const response = await openConfirm(page, "valid-invite-headers", "invite");
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
});
