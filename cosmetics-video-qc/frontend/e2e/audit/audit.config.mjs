/**
 * RUN 10 — FINAL AUDIT (read-only). Dedicated Playwright config for the audit specs.
 *
 * Kept INSIDE frontend/e2e/audit/ so the audit changes nothing outside the paths the
 * run is allowed to touch (the shared playwright.config.mjs is untouched). It reuses
 * the same fake GoTrue provider the normal suite uses, so the specs drive a real
 * /login page with every API mocked.
 *
 * Run from frontend/:
 *   npx playwright test --config=e2e/audit/audit.config.mjs
 */
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { ensureFakeSupabase, FAKE_SUPABASE_PORT } from "../support/fakeSupabase.mjs";

const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const FAKE_SUPABASE_URL = `http://127.0.0.1:${FAKE_SUPABASE_PORT}`;
const FE_ROOT = path.resolve(import.meta.dirname, "..", "..");
const AUDIT_STATE = path.join(FE_ROOT, "e2e", "audit", ".auth", "state.json");

ensureFakeSupabase();

export default defineConfig({
  testDir: ".",
  outputDir: path.join(FE_ROOT, "test-results", "audit"),
  timeout: 240_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "off",
    screenshot: "only-on-failure",
    video: "off",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 20_000,
  },
  projects: [
    { name: "setup", testMatch: /audit\.setup\.mjs/ },
    {
      name: "audit",
      use: { ...devices["Desktop Chrome"], storageState: AUDIT_STATE },
      dependencies: ["setup"],
    },
  ],
  webServer: {
    command: `npx next dev -p ${PORT}`,
    cwd: FE_ROOT,
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 240_000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      NEXT_PUBLIC_SUPABASE_URL: FAKE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "e2e-anon-key",
      SUPABASE_URL: FAKE_SUPABASE_URL,
      SUPABASE_ANON_KEY: "e2e-anon-key",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
