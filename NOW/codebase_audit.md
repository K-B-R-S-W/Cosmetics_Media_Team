# Codebase Audit — 28 September 2026

> Against [implementation_plan.md](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/NOW/implementation_plan.md) (R1–R24) and [Issues.md](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/Issues.md) post-implementation findings.

## Release A — Local Gate Status

> **RELEASE A LOCAL GATE: PASSED** ✅ — 28 September 2026

| Step | Command | Result |
|---|---|---|
| Backend unit suite | `python -m pytest tests/ -v --tb=short` | **109 passed, 2 skipped, 0 failures** |
| Backend linter | `ruff check .` | **All checks passed** |
| Frontend unit suite | `npm test` | **23/23 passed** |
| Frontend build | `npm run build` | **Clean — 8 static pages, 0 errors** |
| Frontend integration | `npm run test:integration` | **Passed (exit 0)** |
| npm audit | `npm audit --omit=dev` | ⚠️ 2 CVEs in Next.js 14 / postcss — **accepted risk** (internal staff tool, fix requires breaking Next.js 16 upgrade, scoped to separate release) |

### Skipped Tests (Expected)

| Test | Reason |
|---|---|
| `test_release_migrations_execute_and_preserve_idempotency_and_pause_barrier` | Requires disposable PostgreSQL — excluded from local gate |
| `test_integration_skip` | Requires `--run-supabase-integration` flag |

### Remaining Warnings (Expected)

| Warning | Scope |
|---|---|
| `google.generativeai` FutureWarning | Release B (R24) — deprecated SDK migration, not Release A |
| Supabase `timeout`/`verify` DeprecationWarning | Upstream library — not actionable here |

---

## Test Baseline — Before vs. After Release A

| Suite | Before Release A | After Release A |
|---|---|---|
| Backend passed | 103 | **109** |
| Backend failed | 1 (`test_forced_slot_resolution_refreshes_database_once`) | **0** |
| Backend collection errors | 2 (`test_archive_manifest`, `test_deploy_health_payload`) | **0** |
| Backend skipped | 2 | **2** (same expected skips) |
| Frontend passed | 22 | **23** |
| Frontend failed | 0 | **0** |
| Ruff | ✅ | ✅ |
| `npm run build` | ✅ | ✅ |
| `npm run test:integration` | Not run | ✅ **Passed** |

---

## Release A Fixes Applied

| # | Finding | File(s) Changed | Resolution |
|---|---|---|---|
| **A1** | Shell injection via `source backend/.env` | [`deploy.sh`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/deploy.sh) | Replaced `source backend/.env` with a safe line-by-line `printf -v` parser. No shell execution of values. ✅ |
| **A2** | Heartbeat leaks `python_path` (`sys.executable`) | [`runner.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/runner.py) | Removed `"python_path": sys.executable` from heartbeat payload. ✅ |
| **A3** | Test collection errors — `scripts/` unreachable | [`backend/pytest.ini`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/pytest.ini) | Changed `pythonpath = .` to `pythonpath = . ..` so repo-root `scripts/` package is importable. Both files now collect and pass. ✅ |
| **A5** | Non-idempotent match path when `idempotency_key` is None | [`presenter.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/intelligence/presenter.py) | Added CAS `.eq("sample_count", old_value)` condition + warning log on the non-RPC path. Orchestrator always passes `idempotency_key=ctx.video_id`. ✅ |
| **A7** | Failed health load doesn't clear stale cache | [`healthCache.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/healthCache.js) | Added `.catch()` handler that clears `cached` and `expiresAt` on loader failure so next request retries fresh. ✅ |
| **A13** | `.coverage` not gitignored | [`.gitignore`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/.gitignore) | Added `.coverage` entry. ✅ |
| **A15** | Test leaks real API keys — env var isolation missing | [`test_provider_settings.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/tests/test_provider_settings.py) | Added `monkeypatch.delenv` for all `GEMINI_API_KEY_*` vars. Test now passes in isolation without leaking real keys into output. ✅ |
| — | `requirements.lock` provenance gate | [`requirements.lock`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/requirements.lock) | Replaced the developer lock with the Ubuntu 24.04 / Python 3.11 lock and added a machine-verifiable provenance gate in CI and deployment. ✅ |
| — | Heartbeat audit test missing assertion | [`test_audit_fixes.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/tests/test_audit_fixes.py) | Added `assert "python_path" not in call_args["value"]` to regression test. ✅ |
| — | Health cache retry not tested | [`healthCache.test.mjs`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/tests/healthCache.test.mjs) | Added test for cache-clear-on-error and retry behavior. ✅ |

---

## Implementation Plan Completion Summary

### ✅ Confirmed Fixed / Implemented

| Plan ID | Description | Evidence |
|---|---|---|
| **R1** | Competitor-scoped synthetic ad identity | [`ad_fingerprint.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/ad_fingerprint.py) uses `FINGERPRINT_VERSION = 2` with `competitor` in hash. 7 tests pass. |
| **R3** | Deploy pause/claim race (atomic gate) | [`migration_015`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_015_atomic_deploy_claim_gate.sql) + double-check in [`runner.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/runner.py). |
| **R4** | Semantic deploy-readiness | [`deploy.sh`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/deploy.sh) parses JSON via `check_health_payload.py`. Checks `paused` pre-resume and `ready` post-resume. |
| **R5** | Secret mask/blank rejection | [`settingsKeyPolicy.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/settingsKeyPolicy.js) rejects empty, whitespace, mask-only values. `DELETE` requires confirmation. |
| **R9** | Presenter idempotency | [`migration_014`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_014_presenter_idempotency.sql) + `record_presenter_match` RPC. Non-RPC path hardened with CAS. |
| **R10** | CTA ranking from ad data | [`ctaMetrics.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/ctaMetrics.js) `rankCtas()` with deterministic tie-breaking. |
| **R11** | Systemd hardening | [`cosmetics-analyzer-worker.service`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/worker/cosmetics-analyzer-worker.service) — `ProtectSystem=strict`, `NoNewPrivileges=true`, `MemoryMax=1536M`. |
| **R13** | Integration test isolation | Supabase integration tests gated behind `--run-supabase-integration` flag. |
| **R14** | Exact RLS rollback path safety | [`generate_007_rollback.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/generate_007_rollback.py) uses `git rev-parse` for worktree root; DSN via `--dsn-env`. |
| **R19** | Safe backfill | [`backfill_ad_ids.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/backfill_ad_ids.py) checks `FINGERPRINT_VERSION`, dry-run by default. |
| **R20** | Unified admin auth | [`adminAuth.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/adminAuth.js) — `crypto.timingSafeEqual`, header-only, used by both privileged routes. |
| **R21** | Minimal public health contract | [`healthContract.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/healthContract.js) — 7 approved fields, no model/host/path exposure. |
| **R23** | Module mode & config rename | `package.json` `"type": "module"`, [`next.config.cjs`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/next.config.cjs), cache dirs in `.gitignore`. |
| **Issues P0** | Admin unlink UI never sent `x-admin-key` | [`PostLinkingPanel.jsx`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/components/PostLinkingPanel.jsx) now sends header. |
| **Issues P1** | `deleteActuals` error discarded | [`unlink-post/route.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/app/api/prediction/unlink-post/route.js) uses atomic `unlink_prediction_post` RPC ([migration_016](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/migration_016_atomic_prediction_unlink.sql)). |
| **Issues P1** | Preflight regex misses migrations 010–012 | [`preflight_release_readonly.sql`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/db/preflight_release_readonly.sql) uses `(00[7-9]\|01[0-2])` pattern. |
| **Issues P2** | Partial ingestion recorded as error | [`ingest_competitor.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/competitors/ingest_competitor.py) uses `"partial" if added else "error"`. |
| **Issues P2** | Provider settings repeated DB queries | [`provider_settings.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/backend/config/provider_settings.py) loads snapshot once via `_load_saved()`. |
| **Issues P2** | Git worktree root validation wrong | Both `generate_007_rollback.py` and `build_support_archive.py` use `git rev-parse --show-toplevel`. |
| **Issues High** | Support archive included untracked files | [`build_support_archive.py`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/scripts/build_support_archive.py) now uses `git ls-files --cached` only. |
| **Issues Medium** | Health endpoint DB query on every call | [`healthCache.js`](file:///e:/1.%20Projects/Cosmetics.lk/Projects/Media%20Team/cosmetics-video-qc/frontend/src/lib/healthCache.js) — 2s TTL, in-flight dedup, failure clears cache. |
| **Issues Medium** | Production DSN on command line | `generate_007_rollback.py` uses `--dsn-env` flag (env var name, not DSN value). |

---

## Open Items — Require Operational Access (Not Blockable Locally)

| Item | What's Needed | Status |
|---|---|---|
| **R2** — Migration 013 dedup strategy | Production DB evidence + disposable Postgres | ❓ Open — needs EC2 |
| **R12** — Real `requirements.lock` | Ubuntu 24.04 / Python 3.11 environment | ✅ Complete — generated and verified on EC2 Python 3.11 |
| **R17** — Hosted acceptance gates | EC2 + Vercel environment | ❓ Open — post-commit |
| **R18** — Credential rotation | Provider consoles + EC2 `.env` | ❓ Open — operational confirmation required |
| **R22** — Expanded CI | GitHub Actions (non-production branch) | ❓ Open — plan step F.1 point 10 |
| **R24** — Google SDK migration | Release B — starts after Release A hosted acceptance stable | ❌ Deferred — **escalation checkpoint: 1 October 2026** |

---

## npm Audit — Accepted Risk Record

| Package | Severity | CVEs | Fix | Decision |
|---|---|---|---|---|
| `next` 14.2.35 | Critical | 23 advisories (DoS, cache poisoning, SSRF, RCE on Windows-hosted) | Requires upgrade to Next.js 16.3.6 (breaking) | **Accepted** — internal staff tool, not publicly exposed. Scoped to separate upgrade release. |
| `postcss` (bundled) | High | 4 advisories (XSS, path traversal, source map disclosure) | Resolved by same Next.js upgrade | **Accepted** — same rationale as above. |

---

## Next Steps

> **Before pushing to GitHub (plan section F.1 step 11):**


1. Review every changed migration, security, and deployment file in the diff
2. Present diff + test evidence for user approval
3. **Do not push until approved**

> **Post-push (plan section G):**
> - Regenerate `requirements.lock` on EC2 Python 3.11 whenever dependencies change
> - Follow G.2 manual deployment runbook (corrected `deploy.sh` not yet on EC2)
> - Complete G.3 hosted acceptance matrix
> - Start Release B (R24) within 7 days of Release A hosted acceptance — **hard checkpoint 1 October 2026**
