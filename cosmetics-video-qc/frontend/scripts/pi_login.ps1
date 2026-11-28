# CHECKPOINT 12 Step 1b: capture a REAL signed-in session, once.
#
# The Playwright harness always boots a fake Supabase on port 54321, so it can
# never show real data. This script is the way round that: it starts the real
# app, opens a browser at the real login page, and waits for YOU to sign in.
# When the session appears it saves the browser state and exits.
#
# The state file lives OUTSIDE the repo in %TEMP%\pi-real\storage.json and is
# never committed. Nothing here touches the database.
#
#   powershell -ExecutionPolicy Bypass -File scripts\pi_login.ps1
#
# Then, in the same shell:
#   $env:PI_REAL_BASE="http://localhost:3210"
#   npx playwright test e2e/product-intel-real-data.spec.mjs --config playwright.real.config.mjs
#
# Requirements: the app running with the REAL environment on PI_REAL_BASE
# (see the report for the exact command).

$ErrorActionPreference = "Stop"

$frontend = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $env:TEMP "pi-real"
$statePath = Join-Path $outDir "storage.json"
$base = if ($env:PI_REAL_BASE) { $env:PI_REAL_BASE } else { "http://localhost:3210" }

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Write-Host "Login capture"
Write-Host "  app       : $base"
Write-Host "  state file: $statePath"
Write-Host ""
Write-Host "A browser window will open. Sign in as the user whose data you want to see."
Write-Host "The window closes by itself once the session cookie is present."
Write-Host ""

$script = @'
const { chromium } = require("@playwright/test");

(async () => {
  const base = process.env.PI_REAL_BASE || "http://localhost:3210";
  const statePath = process.env.PI_STATE_PATH;
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/login?next=%2Fproduct-intel`, { waitUntil: "domcontentloaded" });
  console.log("Waiting for you to sign in...");
  // A Supabase session cookie appears in the context once sign-in succeeds.
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    const cookies = await context.cookies();
    const signedIn = cookies.some((cookie) => /sb-.*-auth-token/.test(cookie.name));
    if (signedIn) {
      const response = await page.goto(`${base}/product-intel?tab=prices`, { waitUntil: "domcontentloaded" });
      if (response && response.status() === 200) {
        await context.storageState({ path: statePath });
        console.log(`Saved session to ${statePath}`);
        await browser.close();
        process.exit(0);
      }
    }
    await page.waitForTimeout(1500);
  }
  console.error("Timed out after 15 minutes; nothing was saved.");
  await browser.close();
  process.exit(1);
})();
'@

$runner = Join-Path $outDir "login-capture.cjs"
Set-Content -Path $runner -Value $script -Encoding UTF8

$env:PI_REAL_BASE = $base
$env:PI_STATE_PATH = $statePath
Push-Location $frontend
try {
  node $runner
} finally {
  Pop-Location
}

if (Test-Path $statePath) {
  Write-Host ""
  Write-Host "Session saved. Run the real-data spec with:"
  Write-Host "  `$env:PI_REAL=`"1`"; `$env:PI_REAL_BASE=`"$base`""
  Write-Host "  npx playwright test e2e/product-intel-real-data.spec.mjs --config playwright.real.config.mjs"
} else {
  Write-Error "No session file was written."
}
