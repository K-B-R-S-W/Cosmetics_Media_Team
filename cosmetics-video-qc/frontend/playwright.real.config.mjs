import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

/**
 * CHECKPOINT 12 Step 1b: REAL-DATA Playwright config.
 *
 * Deliberately separate from `playwright.config.mjs`, which runs
 * `e2e/global-setup.mjs` and therefore starts a FAKE Supabase on port 54321.
 * That is exactly why a "real" run under the normal config is impossible: every
 * request is answered by that fake. This config has:
 *
 *   * NO globalSetup, so no fake provider is started;
 *   * NO webServer, so you point it at an app you started yourself with the real
 *     environment (the report gives the command);
 *   * a storageState captured by scripts/pi_login.ps1, outside the repo;
 *   * trace, screenshot and video on for every test.
 *
 * Usage (Product Intel):
 *   $env:PI_REAL="1"
 *   $env:PI_REAL_BASE="http://localhost:3210"
 *   npx playwright test e2e/product-intel-real-data.spec.mjs --config playwright.real.config.mjs
 *
 * Usage (Trends, mandatory before the Phase 2 checkpoint):
 *   $env:TRENDS_REAL="1"
 *   $env:PI_REAL_BASE="http://localhost:3210"
 *   $env:PI_STATE_PATH="<storage.json from scripts/pi_login.ps1>"
 *   npx playwright test e2e/trends-real-data.spec.mjs --config playwright.real.config.mjs
 *
 * Passing a spec file on the command line is filtered against `testMatch`, so both
 * specs must be listed here or Playwright reports "No tests found".
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BASE_URL = process.env.PI_REAL_BASE || "http://localhost:3210";
const STATE = process.env.PI_STATE_PATH || path.join(process.env.TEMP || "/tmp", "pi-real", "storage.json");

export default defineConfig({
  testDir: path.join(__dirname, "e2e"),
  testMatch: /(product-intel-real-data|trends-real-data|trends-embed-measure|trends-embed-clip)\.spec\.mjs/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120000,
  reporter: [["list"], ["json", { outputFile: "test-results/real-data.json" }]],
  use: {
    baseURL: BASE_URL,
    storageState: STATE,
    trace: "on",
    screenshot: "on",
    video: "on",
    actionTimeout: 30000,
    navigationTimeout: 60000,
  },
  projects: [{ name: "real-data", use: { ...devices["Desktop Chrome"] } }],
});
