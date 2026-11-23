/**
 * P4.2 STEP 0 — sign in once through the real /login page and reuse the session.
 *
 * RUN 8 adds a second real identity (B) with its own storage state, so a spec can
 * hold two independent sessions at the same time. Both go through the same real
 * login page and the same fake GoTrue provider; nothing in src/ changes.
 *
 * The credentials only have to satisfy the local fake provider (any password), so no
 * secret is needed; E2E_EMAIL / E2E_PASSWORD are read first so the same setup also
 * works against a real Supabase test user when they are set.
 */
import { test as setup, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { E2E_USER, E2E_USER_B, resetFakeSupabaseState } from "./fakeSupabase.mjs";

const STATE_A = path.join(".auth", "state.json");
const STATE_B = path.join(".auth", "state-b.json");

// RUN 11 / F-27: tokens and passwords are module state in the fake provider. Reset it
// once at module load, before any setup test signs in, so a second run in the same
// process (or after a leftover provider) starts from the documented fixture state
// instead of failing six auth specs.
resetFakeSupabaseState();

async function signIn(page, email, stateFile) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const password = process.env.E2E_PASSWORD || "e2e-password";

  await page.goto("/login?next=%2Fcompetitors");
  await expect(page.locator("#login-email")).toBeVisible();
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: /^Sign in$/ }).click();

  await page.waitForURL(/\/competitors$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
  await page.context().storageState({ path: stateFile });
}

setup("sign in and save the storage state", async ({ page }) => {
  await signIn(page, process.env.E2E_EMAIL || E2E_USER.email, STATE_A);
});

setup("sign in as the second team member and save the storage state", async ({ page }) => {
  await signIn(page, process.env.E2E_EMAIL_B || E2E_USER_B.email, STATE_B);
});
