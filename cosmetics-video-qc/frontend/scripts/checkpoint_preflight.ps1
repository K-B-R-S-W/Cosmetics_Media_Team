# CHECKPOINT pre-flight for the frontend.
#
# Every gate that has actually caught a real failure, in the order that fails
# fastest first. `npm run build` is here because it is the ONLY gate that catches
# a named import a module does not export: lint has no import/named rule and the
# Playwright tests route() the endpoints, so neither can see it.
#
#   powershell -ExecutionPolicy Bypass -File scripts/checkpoint_preflight.ps1
#   ...\checkpoint_preflight.ps1 -SkipBuild      # fast pass while iterating
#
# Exits non-zero on the first failure. Nothing here writes to the database and no
# network request leaves the machine: the build uses dummy Supabase values.

param(
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$frontend = Split-Path -Parent $PSScriptRoot

function Step($name, $block) {
    Write-Host ""
    Write-Host "=== $name ===" -ForegroundColor Cyan
    $started = Get-Date
    & $block
    if ($LASTEXITCODE -ne 0) {
        Write-Host "$name FAILED (exit $LASTEXITCODE)" -ForegroundColor Red
        exit $LASTEXITCODE
    }
    $elapsed = [int]((Get-Date) - $started).TotalSeconds
    Write-Host "$name ok (${elapsed}s)" -ForegroundColor Green
}

Push-Location $frontend
try {
    # 1. The static import check. Catches a named import that its target module
    #    does not export, which is what broke `npm run build` at CHECKPOINT 12.
    Step "unit tests (incl. productIntelImports)" { npm test }
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Step "lint" { npm run lint }

    if (-not $SkipBuild) {
        # 2. The production build. Dummy values only: the build must never reach a
        #    real Supabase project, S3 bucket or backend .env.
        Write-Host "build env: NEXT_PUBLIC_SUPABASE_URL/SUPABASE_* = build-dummy, S3_* = empty" -ForegroundColor DarkGray
        $env:NEXT_PUBLIC_SUPABASE_URL = "https://build-dummy.supabase.co"
        $env:NEXT_PUBLIC_SUPABASE_ANON_KEY = "build-dummy-anon"
        $env:SUPABASE_URL = "https://build-dummy.supabase.co"
        $env:SUPABASE_ANON_KEY = "build-dummy-anon"
        $env:SUPABASE_SERVICE_ROLE_KEY = "build-dummy-service"
        $env:ON_DEMAND_WAKE = "local"
        $env:S3_BUCKET = ""
        $env:S3_ACCESS_KEY_ID = ""
        $env:S3_SECRET_ACCESS_KEY = ""
        $env:S3_ENDPOINT = ""
        Step "production build" { npm run build }
    }
    else {
        Write-Host ""
        Write-Host "=== production build SKIPPED (-SkipBuild) ===" -ForegroundColor Yellow
        Write-Host "A checkpoint report MUST include a non-skipped build." -ForegroundColor Yellow
    }

    # 3. The specs that exercise the Product Intel UI and the Dashboard section.
    Step "product intel + dashboard playwright" {
        npx playwright test e2e/product-intel e2e/product-intel-dashboard-section.spec.mjs e2e/dashboard-p13.spec.mjs e2e/dashboard-error-r4.spec.mjs --reporter=line
    }
}
finally {
    Pop-Location
}

Write-Host ""
Write-Host "PRE-FLIGHT PASSED" -ForegroundColor Green
