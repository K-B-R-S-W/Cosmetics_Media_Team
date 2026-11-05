/**
 * P4.2 STEP 0 — sign in once through the real /login page and reuse the session.
 *
 * The credentials only have to satisfy the local fake provider (any password), so no
 * secret is needed; E2E_EMAIL / E2E_PASSWORD are read first so the same setup also
 * works against a real Supabase test user when they are set.
 */
import { test as setup, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { E2E_USER } from "./fakeSupabase.mjs";

const STATE = path.join(".auth", "state.json");

setup("sign in and save the storage state", async ({ page }) => {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  const email = process.env.E2E_EMAIL || E2E_USER.email;
  const password = process.env.E2E_PASSWORD || "e2e-password";

  await page.goto("/login?next=%2Fcompetitors");
  await expect(page.locator("#login-email")).toBeVisible();
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: /^Sign in$/ }).click();

  await page.waitForURL(/\/competitors$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
  await page.context().storageState({ path: STATE });
});
