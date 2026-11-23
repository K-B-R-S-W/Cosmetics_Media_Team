/**
 * RUN 10 — FINAL AUDIT (read-only). Signs in once through the real /login page and saves
 * a session for the audit specs, reusing the same fake GoTrue provider the normal suite
 * uses. Nothing in src/ changes and no real account is contacted.
 */
import { test as setup, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { E2E_USER } from "../support/fakeSupabase.mjs";

export const AUDIT_STATE = path.join(process.cwd(), "e2e", "audit", ".auth", "state.json");

setup("sign in as user A for the audit specs", async ({ page }) => {
  fs.mkdirSync(path.dirname(AUDIT_STATE), { recursive: true });
  await page.goto("/login?next=%2Fcompetitors");
  await expect(page.locator("#login-email")).toBeVisible();
  await page.locator("#login-email").fill(process.env.E2E_EMAIL || E2E_USER.email);
  await page.locator("#login-password").fill(process.env.E2E_PASSWORD || "e2e-password");
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await page.waitForURL(/\/competitors$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
  await page.context().storageState({ path: AUDIT_STATE });
});
