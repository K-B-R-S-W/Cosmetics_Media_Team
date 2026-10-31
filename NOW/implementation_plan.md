# Production Implementation Plan — Security, Ads Deduplication & Runtime Hardening

> **Current authoritative revision — 24 September 2026 (issue refresh 4)**
>
> This remediation section supersedes conflicting status, sequencing, migration,
> test, and completion claims in the older plan retained below. The implementation
> baseline is repository commit `ef0b08d` (`Update#46`). Nothing in this revision
> authorizes a production database change, GitHub push, Vercel deployment, secret
> rotation, or EC2 restart. Those actions remain blocked until the plan is audited,
> the code is updated locally, and every local release gate passes.

## A. Post-implementation audit verdict

The implementation is **not production-complete**. Existing local tests establish
useful baseline confidence, but they do not cover several confirmed data-integrity,
deployment-safety, secret-handling, and retry-idempotency defects.

### A.1 Confirmed baseline

- Git baseline: local `HEAD` and `origin/main` were both `ef0b08d`; the application
  worktree was clean during the audit. `Issues.md` is a documentation change outside
  the nested application repository and must be preserved.
- Backend baseline: 83 tests passed with three dependency deprecation warnings.
- Frontend baseline: 11 tests passed in the preceding verification; the Next.js
  production build and Ruff checks also passed.
- `npm audit --omit=dev` reported zero known production dependency vulnerabilities.
- `.github/workflows/ci.yml` is tracked at baseline `ef0b08d`. The supplied updated
  archive omitted it and an older archive contained a different workflow; neither
  archive overrides the repository. The tracked file was opened and verified to contain
  Python 3.11 Ruff/pytest plus Node 22, `npm ci`, frontend tests, and `npm run build`.
  C3.3 therefore extends the tracked workflow rather than recreating CI from an archive.
- Hosting exists on Vercel and EC2, but the post-hardening hosted acceptance suite
  has not been run. Hosting availability is not evidence that the release paths are
  correct.

### A.2 Remediation register

| ID | Severity | Problem | Required outcome |
|---|---:|---|---|
| R1 | Release blocker | Synthetic ad IDs omit `competitor_name`; ads from separate competitors can collide. | Brand identity participates in every synthetic fingerprint and cross-brand ads cannot overwrite each other. |
| R2 | Release blocker | Migration 009 creates/refills a partial backup and changes retained identity fields. | Applied migration history is preserved; deduplication uses an immutable full backup and a tested restore path. |
| R3 | Release blocker | The worker does not re-check deployment pause immediately before every claim. | No scraper or video job can start after the pause barrier is established. |
| R4 | Release blocker | `deploy.sh` treats an HTTP 200 health response as readiness even when the JSON state is offline/error. | Deployment resumes claims only after semantic worker/database readiness checks pass. |
| R5 | Release blocker | Blank and alternative masked values can overwrite stored secrets. | Blank, whitespace-only, all-`*`, all-`•`, and unchanged placeholders are ignored. Explicit deletion uses a separate deliberate operation. |
| R6 | High | Scraper write errors are printed or swallowed and successful status can be reported after partial failure. | Every final failure is structured, logged, returned, and reflected in `scraper_runs`. |
| R7 | High | Timeout/reclaim environment names differ between code and deployment configuration; the hard deadline does not cover the complete post-claim lifecycle. | One documented variable set controls runtime behavior and the full owner-scoped lifecycle is bounded. |
| R8 | High | Several keys saved in the Vercel settings UI are not consumed by EC2 provider clients. | UI claims match runtime behavior; supported provider keys share one resolver, while infrastructure credentials remain environment-managed. |
| R9 | High | Presenter retry side effects can double-increment counters or leave an external identity without a matching database row. | Replaying one analysis attempt produces one logical presenter result and can reconcile interrupted external registration. |
| R10 | Medium | Top CTA is static text. | CTA ranking and counts are computed from returned ad data. |
| R11 | Medium | systemd unit does not match the agreed network-online/hardening contract. | Unit passes verification and survives a controlled reboot with required writable paths only. |
| R12 | Medium | Completed: `backend/requirements.lock` was generated and verified on Ubuntu 24.04/Python 3.11, and CI/deployment enforce its provenance header. | Regenerate and reinstall the lock in the same clean environment whenever direct dependencies change. |
| R13 | Medium | Production-refusal and cleanup in Supabase integration tests are incomplete. | Destructive integration tests cannot target production and always remove their fixtures. |
| R14 | Medium | RLS rollback generation does not fully preserve grant options/default owners and is weakly tested. | Production-specific rollback reproduces all captured ACL/RLS state exactly. |
| R15 | Medium | Critical concurrency, migration, deployment, middleware, recovery, and rollback tests are missing or shallow. | The test matrix in section D is implemented and green. |
| R16 | Medium | Existing master/wiring audits and completion claims are stale. | Audits are regenerated from the final code and contain no unsupported “complete” claim. |
| R17 | Operational gate | Migrations, backup restore, RLS roles, large/long videos, watchdogs, reboot, memory, and alerts are unverified on hosting. | Every production gate in section G has recorded evidence before release sign-off. |
| R18 | Security blocker | Ignored environment files containing apparently live credentials were included in a shareable workspace/archive. Git ignore does not protect copied archives. | Treat all credentials present in shared copies as exposed, rotate them through provider-approved procedures, and add a secret-safe packaging gate. |
| R19 | High | `backend/db/backfill_ad_ids.py` calls the collision-prone fingerprint and would persist R1 at scale if run before remediation. | Backfill is fail-closed, version-aware, competitor-scoped, dry-run-first, and covered by the same migration reconciliation tests as R1/R2. |
| R20 | High | Admin routes use ordinary string equality, accept an admin key in JSON bodies, and disagree about the credential source. | One shared constant-time, header-only, fail-closed admin authorization helper protects every override route without logging credentials. |
| R21 | Medium | Public `/api/health` exposes internal worker/model wording and unbounded operational error detail. | The unauthenticated response is a minimal versioned status contract with no host, model, provider, path, identifier, or raw exception detail. |
| R22 | Medium | CI exists, but it does not enforce the planned migration, middleware, deploy-script, systemd, npm-audit, or secret-scan gates. | Linux CI runs every safe local release check and stores no production credential. |
| R23 | Low | Ignored cache directories are included in copied workspaces and Node reparses ESM tests because package module intent is implicit. | Release archives exclude generated caches and Node module mode is explicit without breaking the CommonJS Next configuration. |
| R24 | High, isolated release | The backend uses `google.generativeai`, whose official repository says support ended on 30 November 2025. | Release A pins it only as a temporary compatibility bridge; isolated Release B migrates to the supported `google-genai` SDK and passes response/embedding/failover regression gates before final production sign-off. |

## B. Non-negotiable implementation rules

1. Make and verify all source changes locally before any push to the production
   branch. Do not test unfinished code by deploying it to EC2 or Vercel.
2. Preserve user changes and unrelated files. Do not rewrite Git history and do not
   edit an SQL migration that may already have been applied to a persistent database.
3. Before selecting the migration strategy, obtain read-only evidence from the
   production migration ledger and schema. If migration 009's applied state cannot be
   proved, treat it as applied and add a corrective migration.
4. Database scripts must be idempotent only where repetition is safe. A backup step
   must fail closed when its target already exists; it must never truncate, refill,
   or silently reuse a previous backup.
5. Every retry/reclaim operation must use ownership compare-and-swap conditions.
   Cleanup must remain path-confined and must never delete an original upload.
6. Never expose, print, commit, or return service-role/provider secret values. Test
   fixtures use recognizable fake values only.
7. A test that mutates Supabase must require explicit opt-in, dedicated integration
   credentials, an allowlisted non-production project reference, and `finally`
   cleanup. Production validation uses purpose-built smoke checks, not the destructive
   integration suite.
8. Do not mark this plan complete from unit-test counts alone. Completion requires
   the local gate in section F and, separately, the hosted gate in section G.
9. Never inspect or print suspected secret values while auditing exposure. Record key
   names/providers only. Assume a credential included in a shared copy is compromised
   until it has been replaced and the previous credential has been revoked.
10. Git ignore is not an archive policy. Any release/support archive must be built from
    an allowlist or clean Git export and must pass a secret/generated-file scan before
    it is shared.

## C. Ordered implementation phases

### Phase C0 — Freeze the baseline and resolve migration state

**Source changes:** none.

1. Record `git status --short`, `git rev-parse HEAD`, Python/Node/npm versions, and
   current test commands in an implementation log.
2. Export read-only production evidence:
   - migration ledger entries/checksums for 007–012;
   - `competitor_ads` columns, indexes, constraints, row count, duplicate count, and
     counts grouped by `ad_archive_id LIKE 'derived_%'`;
   - whether `competitor_ads_dedup_backup_009` or `competitor_ads_bak` exists, plus
     its row count and creation metadata where available;
   - current deployment-pause setting and active job/scraper counts.
   Implement this as one reviewed `backend/db/preflight_release_readonly.sql` file that
   begins with `BEGIN TRANSACTION READ ONLY`, contains only catalog/data `SELECT`
   statements, and ends with `COMMIT`. The operator runs it in Supabase and returns only
   migration names, object names, counts, booleans, and checksums—never ad rows, settings
   values, credentials, URLs, or other content.
3. Select exactly one migration branch:
   - **009 proven unapplied everywhere persistent:** correct migration 009 before it
     is first applied and update its down script/tests.
   - **009 applied or uncertain:** leave migration 009 byte-for-byte unchanged and
     add migration 013 plus a matching down/recovery procedure.
4. Do not mutate production during C0. Any unexplained duplicate/collision or backup
   table mismatch is a stop condition requiring a separate data-recovery decision.

#### C0.1 R18 — Contain and rotate credentials exposed through copied archives

This starts only after the user audits and approves this plan. It is an incident-
containment activity, not an ordinary code deployment.

1. Stop distributing the affected archive/workspace and restrict or delete shared
   copies where possible. Do not upload another diagnostic archive containing ignored
   environment files.
2. Inventory credential **names and providers only** from `backend/.env` and
   `frontend/.env.local`; do not copy values into tickets, logs, shell output, commits,
   screenshots, or evidence documents.
3. Check Git tracking/history and CI artifacts independently. Current files are ignored,
   but that does not prove they were never present in an older commit or artifact.
4. Prepare replacement values and all consumers before revocation. Rotate in bounded
   groups: admin/Basic Auth, model/scraper providers, then Supabase credentials using
   Supabase's approved key-rotation procedure. Update EC2 and Vercel secret stores,
   restart/redeploy only the affected consumers, verify them, then revoke old values.
5. Never restore a revoked value from backup. If a replacement fails, issue another
   replacement and keep the old exposed credential revoked.
6. Add a packaging script/check that creates support archives from tracked allowlisted
   files, excludes `.env*`, caches, local databases, uploads, frames, node modules, and
   build output, then scans the manifest/content for secret patterns before release.

**Security exit evidence:** credential-rotation checklist with key names, provider
timestamps, consumer verification, and revocation status—but no secret values—plus a
clean archive-manifest/secret-scan result.

**Sequence:** after this plan is approved, stop archive sharing and begin R18 before
ordinary code implementation. The read-only C0 database preflight may run in parallel,
but no release proceeds while exposed credentials remain active.

**Exit evidence:** signed-off preflight report and selected migration branch.

### Phase C1 — Fix the six release/security work items

**Required execution order:** C1.1 → C1.2 → C1.6 → C1.3 → C1.4 → C1.5. The shared
admin helper in C1.6 must exist before C1.3 adds any explicit secret-deletion action.

#### C1.1 R1/R19 — Competitor-scoped synthetic ad identity and safe backfill

Files:

- `backend/competitors/ad_fingerprint.py`
- `backend/competitors/ingest_competitor.py`
- `backend/db/backfill_ad_ids.py`
- `backend/tests/test_ad_fingerprint.py`
- `backend/tests/test_phase13_ads_and_youtube.py`

Implementation:

1. Change the helper contract to accept/normalize `competitor_name` and include it in
   the canonical hash object. Keep supplied provider `ad_archive_id` values unchanged.
2. Require a nonempty normalized competitor for synthetic IDs. If the provider ID is
   absent and competitor identity is absent, skip the row with a structured reason;
   do not derive an `unknown` cross-brand identity.
3. Normalize competitor names deterministically: trim, collapse whitespace, and
   case-fold. Do not fuzzy-match or alias brands in the fingerprint layer.
4. Include `competitor_name` in the in-memory deduplication key for defense in depth,
   while retaining the database conflict target selected by the migration design.
5. Preserve `id` and first `captured_at` on upsert; update only mutable ad fields and
   `last_seen_at`.
6. Make `backfill_ad_ids.py` use the corrected competitor-scoped helper. Add an explicit
   fingerprint version/preflight check so an old helper cannot be used accidentally.
   Default to dry-run; require a deliberate apply flag, emit a non-secret mapping/count
   report, and abort on missing competitor identity or unexplained collisions.

Required tests:

- Same content/platform under Brand A and Brand B yields different derived IDs.
- Case/whitespace variants of the same normalized competitor yield the same ID.
- A real supplied provider ID is preserved.
- Stable identity URL parameters affect the hash; tracking/signature parameters do not.
- Missing provider ID plus missing competitor is skipped.
- `_insert_ads()` calls `.upsert(..., on_conflict="platform,ad_archive_id")`, omits
  database `id`/`captured_at`, and deduplicates the batch correctly.
- Backfill dry-run performs no update; apply refuses the old fingerprint version and
  reports/rejects cross-brand or missing-competitor collisions.

#### C1.2 R2 — Repair migration and rollback safety

Files depend on C0:

- Corrected `backend/db/migration_009_ads_dedup.sql` and down script only if 009 is
  proven unapplied; otherwise new `migration_013_*` up/down artifacts.
- The single existing `backend/db/backfill_ad_ids.py` utility owned by C1.1, plus
  migration orchestration and focused migration tests. C1.2 must not create a second
  backfill implementation.

Implementation:

1. Take an immutable **full** copy of `competitor_ads` before deduplication or re-keying.
   Use a release-specific name and fail if it already exists. Store row count and a
   deterministic checksum/aggregate alongside the deployment evidence.
2. Never create or refill that backup from inside a rerunnable migration.
3. Re-key existing `derived_` IDs with the corrected Python canonicalization. C1.1's
   `backfill_ad_ids.py` is the sole owner of canonicalization and dry-run mapping; C1.2
   consumes its reviewed mapping for transactional database application. The mapping
   contains old key, new key, competitor, collision group, retained row, and proposed
   changes. Do not implement another hash or use an approximate SQL hash.
4. For duplicate groups, retain the oldest row identity (`id`, `competitor_name`,
   `platform`, first `captured_at`) and copy only approved mutable fields from the newest
   row. Never replace the retained competitor identity.
5. If an earlier cross-brand collision already overwrote a row, report it as
   unrecoverable from the current table alone. Recover only from a verified backup or
   re-scrape source; do not invent the missing row.
6. Add/verify the uniqueness object using the exact name expected by upsert and rollback.
7. The rollback must restore the full pre-change table after a fresh post-change backup.
   Document that rollback discards ads captured after the pre-change snapshot.

Acceptance tests:

- Up and down scripts execute against a disposable PostgreSQL/Supabase-compatible DB.
- Running the preflight twice does not modify data; running apply twice either proves
  no-op safety or fails with an explicit already-applied condition.
- Full row count/checksum restores exactly after down/restore.
- Cross-brand synthetic ads remain separate; same-brand repeats retain first identity.

#### C1.3 R5 — Prevent accidental secret replacement

Files:

- `frontend/src/lib/settingsKeyPolicy.js`
- `frontend/tests/settingsKeyPolicy.test.mjs`
- settings-key route/UI as required for explicit deletion behavior.

Implementation:

1. Trim first, then ignore empty/whitespace-only values.
2. Ignore any nonempty value composed entirely of `*` or `•`, including the current
   placeholder. Do not broadly ignore mixed values because legitimate keys can contain
   punctuation.
3. Reject CR/LF and non-string values as today.
4. Do not use blank input to delete a key. If deletion is required, add a separate
   authenticated action requiring an explicit key name and confirmation. This action
   is implemented only after and through the shared C1.6 admin authorization helper.
5. Return only configured/unconfigured state or masks; never return secret material.

Required tests cover `""`, spaces, `********`, one/many bullets, current mask, mixed
mask-plus-text, CR/LF, unknown keys, normal replacement, and explicit deletion.

#### C1.4 R3 — Close deployment pause/claim races

Files:

- `backend/worker/runner.py`
- `backend/worker/deploy_gate.py`
- `backend/tests/test_deploy_gate.py`
- worker claim/recovery tests.

Implementation:

1. Check the pause flag immediately before every scraper claim and immediately before
   every video claim. A previous loop-level check is not sufficient.
2. Make `drain` fail unless pause is currently set. After setting/observing pause, wait
   at least one complete worker poll interval before accepting zero active work.
3. Require two consecutive stable-zero observations and re-read the pause flag on every
   poll. Track active row IDs/`started_at`, not only a single total count, so a new start
   resets the stability window.
   The active analysis set includes `status='running'` and the transitional
   `status='waiting' AND current_stage='reclaim_cleanup'`. The active scraper set includes
   `running` and any future explicitly in-progress recovery state, but not ordinary
   `queued` work that is intentionally held by the pause gate. Define these predicates
   once and reuse them for status/drain reporting.
4. On timeout or database/read error, leave claims paused and return nonzero. Never
   auto-resume in an error handler.
5. Keep pause representation and key name identical between writer and runner; add a
   shared parser/helper rather than duplicating truthiness logic.

Tests must deterministically simulate pause changing during scraper execution, a claim
attempt at the boundary, running and waiting/reclaim-cleanup analyses, active scraper
recovery, queued-but-paused work, zero→new-running→zero drain observations, pause
disappearing, database errors, and timeout behavior.

#### C1.5 R4/R21 — Make deployment readiness semantic and public-safe

Files:

- `frontend/src/app/api/health/route.js`
- `deploy.sh`
- health and deployment tests.

Implementation:

1. Define a versioned health JSON contract containing database state, worker state,
   heartbeat age, deployment pause state, and an overall status/reason.
2. Return HTTP 200 only for states intentionally considered live by external uptime
   monitoring. Return 503 for database failure, absent/stale worker, malformed state,
   or internal health errors. A deliberately paused but heartbeat-online worker may be
   200/degraded, but must be distinguishable from ready-to-resume.
3. In `deploy.sh`, parse JSON with the deployed Python runtime rather than checking
   `curl --fail` alone. Before resume, require database healthy + worker online/fresh +
   pause acknowledged. After resume, poll again and require overall `ok`.
4. Bound every health wait. On failure, keep pause set, print a non-secret diagnostic,
   and exit nonzero. Do not claim deployment success.
5. Because `/api/health` is intentionally public, expose only contract version, overall
   status, coarse worker state, deployment-pause boolean, heartbeat freshness bucket,
   and server timestamp. Do not expose model/provider names, host/process identity,
   filesystem paths, database details, raw exceptions, or upstream response text.
6. Keep detailed diagnostics behind existing authenticated administration access or in
   server logs with secret/error sanitization. Public messages use a bounded allowlist.

Tests cover healthy, paused-online, stale, offline, database error, malformed JSON,
HTTP failure, startup timeout, post-resume failure, and assertions that forbidden
internal fields/details never appear in public success or failure responses.

#### C1.6 R20 — Unify and harden admin override authorization

Files:

- New shared server-only admin authorization helper.
- `frontend/src/app/api/settings/keys/route.js`
- `frontend/src/app/api/prediction/unlink-post/route.js`
- `frontend/src/app/components/PostLinkingPanel.jsx`
- focused route/helper tests.

Implementation:

1. Resolve `ADMIN_OVERRIDE_KEY` from one documented source. Production uses deployment
   environment configuration; local-file fallback, if retained for development, must be
   explicitly development-only and shared by every route.
2. Accept the override only in one canonical request header. Remove JSON-body
   `adminKey`/`adminPassword` support so generic body/access logging cannot capture it.
3. Compare fixed encodings with Node's constant-time comparison primitive. Handle
   different lengths without throwing or reverting to ordinary equality.
4. Fail closed with 503 when unconfigured and 403 when invalid. Return the same bounded
   unauthorized shape for all bad values and never echo either value.
5. Redact the canonical admin header in platform/application logs and add bounded
   failed-attempt logging/rate protection appropriate to the existing authenticated app.
6. Update the UI to send the header only and clear the in-memory field after the
   privileged operation completes or the component unmounts.

Tests cover correct/incorrect/different-length values, missing configuration, forbidden
body-only credentials, both routes using the same helper/source, no credential in logs
or responses, and successful privileged behavior.

**C1 exit gate:** all focused tests pass and every blocker reproduction is closed:
cross-brand ad collision is separated (R1), blank/masked secret replacement is ignored
(R5), a pause arriving during scraper work prevents the next claim and drain observes
transitional reclaim work (R3), an HTTP-200/offline health payload is rejected by deploy
(R4), and JSON-body-only admin credentials are rejected by both privileged routes (R20).

### Phase C2 — Reliability and wiring completion

#### C2.1 R6 — Structured scraper outcomes

- Replace operational `print()` calls and silent `except/pass` paths with structured
  logging carrying run ID, platform, account, stage, and bounded error text.
- `_insert_posts()` must either return per-row failures explicitly or raise an aggregate
  failure; it must never count a failed write as success.
- Failure to load active targets, create/update the batch row, write a snapshot, or
  generate analysis must be represented in the returned result and final run state.
- Define statuses precisely: `success` = all required stages succeeded; `partial` = at
  least one durable result plus one failure; `error` = no usable result or control-row
  persistence failure.
- Persist totals and the final error once. If final status persistence itself fails,
  raise so the worker can surface/recover the failure.

#### C2.2 R7 — One timeout/reclaim contract

- Canonical variables are `WORKER_JOB_HARD_TIMEOUT_SEC`,
  `WORKER_SCRAPER_HARD_TIMEOUT_SEC`, and `WORKER_RECLAIM_AFTER_SEC`.
- Remove `VIDEO_JOB_TIMEOUT_SEC`/`JOB_STALE_AFTER_SEC` after one explicit compatibility
  release, or support them temporarily with a warning and documented precedence.
- Validate invariant `reclaim_after >= job_hard_timeout + safety_margin` at startup;
  invalid configuration must fail closed before claims begin.
- Apply the video deadline to the complete post-claim lifecycle: lookup, download,
  processing, persistence, completion, and guarded cleanup—not only `process_job()`.
- Keep owner-scoped failure updates and ensure watchdog/startup reclaim performs the
  same idempotent cleanup without deleting original uploads.

#### C2.3 R8 — Align settings UI and EC2 provider consumption

- Classify keys into:
  - **Environment-only infrastructure:** Supabase URL/service role/anon key, Basic Auth,
    admin override, healthcheck URLs. Remove these from editable database-backed UI or
    label them read-only/restart-required; never pretend they hot-reload.
  - **Runtime provider keys:** Gemini, Groq, Apify, Face++, ACRCloud, RapidAPI/SongFinder,
    and YouTube. Route all of these through one backend resolver with documented
    precedence, validation, bounded cache, and masked logging.
- Vercel writes and EC2 reads must target the same approved settings record through
  service-role access. A saved key must be proven observable by the provider client
  without revealing its value.
- Resolver failure must not silently fall back to a stale/incorrect key without a
  structured warning identifying only the source category.

#### C2.4 R9 — Presenter retry idempotency

- Introduce a deterministic operation/idempotency key derived from analysis attempt and
  face slot, enforced by a database uniqueness constraint or transactional RPC.
- Replace read-then-increment with an atomic compare/upsert operation that cannot count
  the same attempt twice.
- Persist an external-registration intent before calling Face++; record returned ID and
  reconcile `pending` operations after interruption.
- If an external identity exists but its local cluster row is absent, reconcile it or
  mark a recoverable error; do not silently return an unrelated fallback.
- Add replay, concurrent retry, external-success/local-failure, and reconciliation tests.

#### C2.5 R10 — Real top-CTA metric

- Aggregate nonblank CTA text from the ads returned to the page, normalize display
  casing/whitespace, sort by count descending with deterministic tie-breaking, and show
  counts. Render a clear empty state when no CTA data exists.
- Unit-test empty, one CTA, ties, duplicates, and mixed casing.

#### C2.6 R11/R12 — Runtime unit and dependency lock

- Update systemd ordering to `Wants=network-online.target` and
  `After=network-online.target`; apply the selected `ProtectSystem` policy consistently
  with only the verified writable paths. Preserve `PrivateTmp` and `NoNewPrivileges`.
- Validate with `systemd-analyze verify` on Ubuntu before installation and later with a
  controlled reboot.
- Generate `backend/requirements.lock` in a clean Ubuntu 24.04/Python 3.11 environment
  from reviewed direct requirements. Remove the provisional marker, pin transitive
  versions, install into a fresh venv, run tests/import smoke checks, and record the
  Python/pip platform used. Do not hand-edit resolved versions.
- Release A may pin the currently working legacy client only as a temporary compatibility
  bridge so hardening and SDK regression risk are not combined. Record the accepted
  unsupported-dependency risk and its expiry: Release B starts immediately after Release
  A hosted acceptance and must complete within seven calendar days. It is not a waiver
  for final production sign-off.

**C2 exit gate:** all provider, scraper, timeout, presenter, CTA, unit-file, and clean-
environment dependency tests pass locally for Release A.

### Phase C3 — Database/test harness hardening

#### C3.1 R13 — Safe Supabase integration tests

1. Require `--run-supabase-integration`, `SUPABASE_INTEGRATION_URL`, a dedicated
   integration service key, and an explicit expected disposable project ref.
2. Parse and compare project refs. Refuse known production URL/ref and refuse execution
   when the ordinary production URL is absent, ambiguous, or equal to integration.
3. Give every fixture a run-specific prefix and register cleanup before the first
   mutation. Cleanup runs in `finally`, including partial setup failures.
4. Never truncate shared tables. Assert the post-test query finds zero rows with the run
   prefix.

#### C3.2 R14 — Exact RLS rollback generation

- Require output outside the Git worktree and refuse overwrite without an explicit flag.
- Capture/recreate table, sequence, schema, and function ACLs; grantor/grantee; grant
  options; RLS/force-RLS flags; policies; and default privileges for every relevant
  owner, including function-only owners.
- Quote identifiers/literals safely and generate a checksum manifest.
- Test mixed owners, quoted names, `PUBLIC`, grant options, default ACLs, functions,
  sequences, and repeated generation. Validate the generated SQL against a disposable
  PostgreSQL instance and compare before/after catalog snapshots.

#### C3.3 R22 — Expand the existing CI into the release gate

The current `.github/workflows/ci.yml` exists and runs Python 3.11 Ruff/pytest plus
Node 22 frontend tests/build. Therefore the report that CI was deleted is not applicable
to this checkout. Extend the existing workflow rather than recreating it.

Before editing, record `git ls-files .github/workflows` and review the tracked file from
the exact implementation baseline SHA. If a later checkout legitimately differs, update
that tracked version deliberately; never reconstruct CI from an incomplete ZIP/archive.

- Add shell syntax/static checks for `deploy.sh` and execute its mocked readiness/drain
  test suite without sudo or production credentials.
- Run `systemd-analyze verify` against the unit on Linux with paths/environment adapted
  only for validation—not by weakening the production unit.
- Start a disposable PostgreSQL/Supabase-compatible service for migration up/down,
  rollback-generator, constraint, and RLS catalog tests.
- Run real `next start` middleware/health integration tests after `next build`.
- Add `npm audit --omit=dev`, Python dependency/advisory scanning selected during
  implementation, and tracked-file/history secret scanning with reviewed false-positive
  suppression. Never inject production keys into pull-request CI.
- Upload only non-secret test reports. Pin third-party GitHub Actions by reviewed major
  version or immutable SHA according to repository policy.
- Protect the production branch so required CI must pass before merge; verify the actual
  GitHub required-check setting separately because YAML cannot prove branch protection.

#### C3.4 R23 — Repository and archive hygiene

- Keep `.ruff_cache/` and `.pytest_cache/` ignored and exclude them from every support/
  release archive; they need not be deleted from a developer machine to pass source
  review. Confirm no cache path is tracked.
- Remove Node's module-reparse warning deliberately. Because `next.config.js` currently
  uses CommonJS, either rename it to `next.config.cjs` before setting frontend
  `package.json` to `"type": "module"`, or isolate ESM-only test helpers. Choose the
  smallest option that keeps `next build`, `next start`, and Node tests green.
- Add an archive-manifest test covering environment files, caches, databases, generated
  media, `node_modules`, `.next`, and Python virtual environments.

### Phase C4 — Isolated R24 Google SDK migration (Release B)

R24 is deliberately excluded from the Release A hardening diff, commit, lock, and
rollback. [Google's official legacy SDK repository](https://github.com/google-gemini/deprecated-generative-ai-python)
states support ended on 30 November 2025, while the
[official migration guide](https://ai.google.dev/gemini-api/docs/migrate) identifies
`google-genai` as the supported GA SDK. Therefore this is a short isolation boundary,
not an indefinite deferral.

1. Start after Release A hosted acceptance is stable. Complete and deploy Release B
   within seven calendar days; if that window cannot be met, production sign-off remains
   open and the accepted-risk record must be escalated rather than silently extended.
   **Absolute escalation checkpoint: 1 October 2026.** On that date, if Release A hosted
   acceptance has not established a Release B start date, explicitly choose and record
   one of two outcomes: move R24 into the pre-production critical path, or pause final
   production sign-off pending an approved dated R24 release slot. The checkpoint does
   not move when Release A slips, and it does not replace the seven-day post-A limit.
2. Use the official migration guide current at implementation time. Keep SDK-specific
   code behind the existing agent/model abstraction and put the migration in its own
   commit/release.
3. Preserve explicit model IDs, generation configuration, safety behavior, timeout,
   error classification, key rotation/failover, usage accounting, and embeddings.
4. Capture a non-secret embedding compatibility baseline before changing SDKs: model ID,
   vector dimension, normalization expectations, and deterministic fixture comparisons.
   Do not compare/store production text in test evidence.
5. If the supported SDK/model changes vector dimensions or materially changes the
   embedding contract, stop. Design a separately reviewed versioned re-embedding/data
   migration; never mix incompatible vectors in `content_embeddings`.
6. Add adapter contract tests with mocked supported-client responses/errors and one
   explicit opt-in smoke test using a non-production provider key.
7. Remove the legacy import/package only after repository search proves no runtime path
   uses it. Regenerate a separate Release B Linux/Python 3.11 lock and rerun all agent,
   embedding, report, provider-failover, and complete backend tests.

**C4 exit gate:** generation/report parity passes, key failover passes, embedding
dimension/compatibility is proven or an approved versioned migration is complete, the
legacy package/import is absent, and the clean Release B lock installs reproducibly.

## D. Required test matrix

The following coverage is mandatory even if the existing 83 backend and 11 frontend
tests remain green.

### D.1 Backend unit and concurrency tests

- `test_ad_fingerprint.py`: competitor scoping and URL canonicalization matrix.
- `test_phase13_ads_and_youtube.py`: real upsert payload/conflict assertions.
- `test_deploy_gate.py`: pause barrier, stable-zero drain, timeout/error behavior.
- `test_worker_reclaim_and_cleanup.py`: claim-boundary failures, CAS loss, attempts cap,
  waiting adoption, self-exclusion, original-upload preservation, and every terminal path.
- `test_scraper_reaper.py`: queued/running ownership, thresholds, totals, one progress
  ping/account, watchdog recovery, and no terminal-row rewrite.
- `test_recovery_cli.py`: dry-run and apply semantics, hostname guard, race loss, cleanup.
- `test_query_stats.py`: corrected statistics behavior, not merely import coverage.
- scraper outcome tests: partial writes, batch-row failures, snapshot and analysis errors.
- presenter idempotency/reconciliation tests.

### D.2 Database tests

- Parse and execute every up/down migration against a disposable compatible database.
- Verify exact constraints/index names used by application upserts.
- Verify migration 013 or corrected 009 with representative cross-brand collisions,
  duplicate freshness, immutable identity, full restore, and checksum reconciliation.
- Verify RLS with anonymous, authenticated, service-role, and function-execution cases.
- Verify generated rollback SQL restores catalog state exactly.

### D.3 Frontend and deployment tests

- Secret policy matrix and explicit deletion authorization.
- Shared admin authorization tests: constant-time helper behavior, canonical header only,
  source consistency, fail-closed configuration, redacted logs, and both protected routes.
- CTA aggregation component/helper tests.
- Run a real `next start` test: exact `/api/health` exemption, protected page/API 401,
  missing-credential 503, valid Basic Auth, and spoofed forwarding-header rejection.
- Health contract tests with HTTP/JSON assertions and public-field information-disclosure
  negative tests for every success/failure branch.
- Deployment script tests with mocked systemd/curl responses: unhealthy 200 JSON must
  fail; paused-online pre-resume and fully ready post-resume must pass.

### D.4 Static and supply-chain checks

- Ruff pinned baseline, Python compile/import smoke, backend pytest with integration
  excluded, frontend unit tests, Next production build, `npm audit --omit=dev`, and
  secret/history scans.
- Shell syntax check for deployment scripts and `systemd-analyze verify` in Linux CI.
- Release B only: Google SDK adapter/generation/embedding/failover tests and a search
  proving deprecated imports/packages are absent. Release A instead verifies the legacy
  package is exactly pinned and records the seven-day accepted-risk expiry.
- Archive manifest and secret scan proving `.env*`, caches, local databases, generated
  media, dependencies, build output, and virtual environments are excluded.
- CI workflow test/review proving all safe local gates run on pull requests without
  production secrets.

## E. Per-file implementation map

Expected changes are limited to the smallest set justified by tests:

- Ads: `backend/competitors/ad_fingerprint.py`, `ingest_competitor.py`,
  `backend/db/backfill_ad_ids.py`, selected migrations/backfill, and ad tests.
- Deploy/worker: `backend/worker/runner.py`, `deploy_gate.py`, service unit, `deploy.sh`,
  health route, environment examples, and focused tests.
- Secrets/providers: settings key policy/route/UI, backend provider resolver and each
  affected Face++/ACRCloud/RapidAPI/YouTube client, plus tests.
- Admin/health security: shared server-only admin-auth helper, both privileged routes,
  caller UI, minimal public health contract, and information-disclosure tests.
- Presenter: presenter service, one additive migration/RPC if required, recovery logic,
  and tests.
- Release B only — model SDK: backend model adapter/base agent, requirements/lock, and
  generation/embedding/failover tests.
- UI: competitors page plus a testable CTA aggregation helper/component.
- Database safety: `backend/db/preflight_release_readonly.sql`, migration tests,
  integration guards, rollback generator/tests.
- Delivery hygiene: `.github/workflows/ci.yml`, archive packaging/manifest check,
  frontend module-mode configuration, and ignore rules only where required.
- Documentation: `Issues.md`, `NOW/master_spec_gap_audit.md`, `NOW/wiring_audit.md`, this
  plan, environment variable documentation, deployment runbook, and evidence log.

Do not combine unrelated formatting or broad refactors with these changes.

## F. Local release gates — required before each GitHub release

### F.1 Release A — security/runtime hardening

Run from a clean checkout using production-equivalent supported versions. Release A
contains R1–R23 and explicitly excludes R24 code/package changes:

1. Backend and frontend focused regression tests for R1–R23.
2. Complete backend unit suite with Supabase integration tests explicitly excluded.
3. Frontend unit suite and `next build`.
4. Ruff/compile/import checks.
5. Fresh Linux/Python 3.11 venv install from the final lock.
6. Disposable database migration up/down and RLS rollback tests.
7. Local `next start` middleware/health integration tests.
8. Deployment-script mocked readiness/drain tests.
9. `npm audit --omit=dev`, Python dependency scan, tracked/history secret scan, and a
   secret-safe archive dry run.
10. Execute the complete GitHub Actions workflow on a non-production branch and verify
    every required check—not merely the workflow file—passes.
11. `git diff --check`, review of every changed migration/security/deployment file, and
    a final clean/intentional `git status` inventory.

Record command, version, exit code, and result. Any skipped required test is a failed
gate unless this plan is revised and re-approved. After the gate passes, stop and present
the diff/test evidence for user approval. **Do not push yet.**

### F.2 Release B — isolated R24 SDK migration

From the accepted Release A tag/SHA, change only the model adapter, SDK dependency/lock,
and their tests/documentation. Run C4's complete parity, failover, embedding, report,
clean-lock, backend, static, dependency, and opt-in provider smoke gates. Confirm the diff
does not include migrations, deployment-gate behavior, unrelated refactors, or Release A
fixups. Stop for separate user approval before pushing Release B.

## G. Commit, deployment, and hosted acceptance gate

This section executes only after explicit user approval following the local gate.

### G.1 Commit structure

Release A uses reviewable commits in dependency order:

1. Regression tests and ad identity/backfill/migration repair.
2. Secret policy, shared admin authorization, provider configuration, and minimal health
   contract.
3. Deploy pause/readiness and worker timeout hardening.
4. Scraper/presenter idempotency and CTA behavior.
5. Integration/RLS rollback tests, systemd/lock, expanded CI, archive hygiene, and
   documentation.

Release B starts from the accepted Release A tag/SHA and contains one isolated R24
commit (plus its regenerated lock and tests). Do not squash it into Release A.

Rebase/merge policy must preserve reviewed migration contents. Push to a non-production
branch first if the repository permits; do not let an intermediate commit auto-deploy.

### G.2 Release A hardened deployment sequence

Because the currently deployed `deploy.sh` does not yet contain the corrected gate, the
first deployment uses a reviewed manual runbook:

1. Verify exact release SHA and clean EC2 checkout; preserve `backend/.env` outside the
   worktree with mode 600.
2. Confirm R18 credential rotation/revocation evidence is complete without printing
   values; the approved replacement credentials must already be installed in the
   appropriate EC2/Vercel/provider stores.
3. Take and checksum the full database dump; restore-test the copy and reconcile key
   table row counts.
4. Set deployment pause manually, wait at least one full old-worker poll interval, and
   verify the exact C1.4 active-work predicate is stable-zero twice: analysis rows in
   `running` plus `waiting/reclaim_cleanup`, and scraper rows in `running` plus any
   explicitly in-progress recovery state. Ordinary queued work held by pause is excluded.
   Record both observations and active row identifiers/timestamps; any new start resets
   the stable-zero window.
5. Stop the EC2 service and verify no worker process remains.
6. Take the immutable full competitor-ad backup and verify count/checksum.
7. Apply only the reviewed migration branch selected in C0 and run database invariants.
8. Fast-forward EC2 to the exact approved SHA; install the final lock; install/verify the
   systemd unit; start the worker while pause remains set.
9. Verify fresh heartbeat, database connectivity, worker identity, and paused-online
   health. Resume claims only then; require post-resume overall health.
10. Allow the Vercel production deployment only at the reviewed compatibility point and
   verify Basic Auth plus exact health exemption.
11. On any failure, keep claims paused and execute the relevant reviewed rollback. Never
    improvise a destructive restore.

### G.3 Release A hosted acceptance matrix

- Anonymous/authenticated/service-role RLS and function execution.
- Confirm every exposed old credential is revoked and every replacement consumer works;
  verify logs/responses contain no credential values.
- Save/update/mask/delete behavior for supported settings without exposing values.
- Admin-key body submission is rejected; canonical-header authorization works on both
  privileged routes and invalid attempts reveal no configuration detail.
- Two identical competitor scrapes: stable row IDs, first `captured_at`, advancing
  `last_seen_at`, and no duplicate growth.
- Two competitors with identical ad creative remain distinct.
- One successful and one intentionally failing scraper run with correct final statuses.
- Video cases: below 4 MB, above 4 MB, near/above 50 MB, release-target reel, and one
  20-minute informational case.
- Forced persistence failure, worker kill, timeout, reclaim, attempts-cap, and artifact
  cleanup; original upload survives.
- Deployment drain during active scraper and active video: no post-barrier claim.
- Healthcheck process/progress alerts, stale heartbeat behavior, memory/swap/cgroup
  evidence, disk cleanup, and CPU-credit observation.
- Controlled EC2 reboot: service starts, heartbeat returns, pause behavior is correct,
  and a queued test job completes.
- Vercel protected routes, exact health route, malformed/spoofed auth, and missing env
  fail-closed behavior.
- Public health responses contain only the approved minimal field allowlist in healthy,
  paused, stale, database-error, and no-heartbeat states.
- Create one support archive through the approved packaging path and verify its manifest
  and secret scan before deleting the test artifact.

### G.4 Release B SDK deployment and acceptance

1. Start only after Release A hosted acceptance is recorded as stable. Use the corrected
   deploy pause/drain/readiness path from Release A and deploy the separately approved
   Release B SHA/lock.
2. Run generation/report smoke tests across configured Gemini-key failover without
   logging prompts, keys, or provider response bodies.
3. Run the approved non-production embedding fixture and verify dimension/contract
   parity. Query production metadata/counts only; do not recompute or mix production
   vectors unless a separately approved versioned migration exists.
4. Monitor error classification, provider fallbacks, report completion, latency, and
   usage accounting for the agreed observation window.
5. On regression, roll back only Release B code/lock to the accepted Release A SHA; do
   not undo Release A security/database hardening.

### G.5 Final completion criteria

The remediation is complete only when:

- R1–R24 have code/test evidence and no unresolved release/security blocker remains;
- the 1 October 2026 R24 escalation checkpoint has a recorded outcome if Release B was
  not already scheduled/completed by then;
- every local gate and applicable hosted acceptance case is recorded as pass;
- migration/rollback artifacts and checksums are stored in the approved secure location;
- production secrets are rotated only after replacement paths are proven;
- `master_spec_gap_audit.md`, `wiring_audit.md`, and `Issues.md` are refreshed from the
  final SHA; and
- the user reviews the final evidence and explicitly authorizes production sign-off.

## H. Stop/rollback conditions

Stop immediately and keep claims paused if any of the following occurs:

- migration state/checksum differs from the reviewed preflight;
- ad backup is missing, reused, mutable, or fails row-count/checksum verification;
- a backfill proposes an unexplained cross-brand merge;
- stable-zero drain cannot be established;
- worker/database semantic health is not fresh after restart;
- RLS blocks service-role operation or permits anonymous protected access;
- cleanup targets escape approved download/frame roots;
- dependency lock cannot install reproducibly; or
- any suspected exposed credential remains active, appears in a new archive/log, or has
  no verified replacement consumer;
- a public health/admin response exposes internal diagnostics or credential material;
- required GitHub CI checks are absent, bypassed, or run with production secrets; or
- the 1 October 2026 R24 escalation checkpoint passes without a recorded decision,
  Release B exceeds the seven-day isolation window, or embedding compatibility cannot
  be proved without an unreviewed production-vector migration; or
- any required local/hosted test fails.

Rollback must use the reviewed artifact for the specific phase. Code rollback must not
precede schema compatibility checks. Secret revocation is irreversible; issue another
new credential rather than restoring a revoked one.

---

## Archived pre-audit plan

The remainder of this document is retained for historical design detail. Where it
conflicts with sections A–H above—especially claims that work is complete, migration
009 backup behavior, settings behavior, deployment readiness, or test sufficiency—the
current authoritative revision wins.

**Repository:** `cosmetics-video-qc`
**Scope:** Security `S1–S9`, ads/scraper deduplication `F1–F16`, and hosting/runtime `H1–H12`.
**Execution model:** Production only; no staging database exists. Every SQL migration below is run against the production Supabase database after the Phase 0 gates pass.
**Plan-only boundary:** This document defines the implementation. It does not modify application code, migrations, infrastructure, credentials, or production data.

## 0. Evidence rules and baseline corrections

- `[VERIFIED in code]` means the statement is supported by the current repository and includes a file/line reference.
- `[UNVERIFIED — check on prod: <exact command>]` means the repository cannot prove the production state; the listed command/check is mandatory before the related go/no-go decision.
- The supplied repository context says the source archive has no `.git`; therefore this plan gives Git commands for the operator to run and does not assert commit/tag history.
- The master audit reports Phases 0–13 complete and Phase 14 deferred [VERIFIED in audit: `NOW/master_spec_gap_audit.md:9-18,229-275`]. This plan hardens the existing V1 implementation; it does not implement Prediction v2 ML.
- The wiring audit is used as a data-flow map only. Its “zero critical issues” conclusion is not treated as correctness evidence.

Corrections to the previous plan:

- `backend/competitors/ingest_competitor.py:61-93` currently inserts ads with `.insert()`; there is no current `compute_ad_fingerprint()` helper. Add the helper and use it for both live ingestion and backfill.
- `backend/worker/runner.py:118-192` catches and logs video/report/finding persistence errors; therefore the caller currently cannot fail the job on a save error. Change the save function to retry and raise on final failure.
- `backend/worker/job_claim.py:149-159` defines `heartbeat()` but has no caller; only stage progress currently refreshes the job heartbeat [VERIFIED in code: `backend/worker/orchestrator.py:55-60,71-156`].
- `backend/worker/runner.py:194-227` returns an existing local `file_path` before downloading from Storage, and `runner.py:119-123` overwrites `videos.file_path` with that local path. Cleanup must never delete an original local upload and must preserve `storage_path`.
- `frontend/src/middleware.js` does not exist. `frontend/src/app/api/settings/keys/route.js:84,158,223` contains the hardcoded admin fallback and merges `process.env` into the response.
- `backend/tests/test_phase13_ads_and_youtube.py:244-269` is the ads test; it mocks `.insert()`, not `.upsert()`.
- `fallbackUsed` is not a current identifier. The report route uses `isLegacyFallback` [VERIFIED in code: `frontend/src/app/api/analyze/[jobId]/report/route.js:165-185`]. F11 is corrected below instead of implementing a nonexistent variable.

### Current hosting baseline

Hosting is provisioned and reported clean, but runtime behavior has not yet been tested. This plan does not repeat instance creation, Vercel project creation, or initial schema provisioning. Phase 0 performs one deliberately small pre-change upload and one scrape to establish a diagnostic baseline; the full regression suite remains post-deployment.

- Vercel hosts only `cosmetics-video-qc/frontend`; the EC2 systemd worker runs the long video-analysis pipeline [VERIFIED in hosting log: `hosting-progress-log.md:19-38`].
- The actual GitHub repository is `K-B-R-S-W/Cosmetics_Media_Team`, with `cosmetics-video-qc/` nested below the repository root [VERIFIED in hosting log: `hosting-progress-log.md:23-38`].
- EC2 is the Ubuntu 24.04/t3.small worker, with the service installed at the corrected nested path [VERIFIED as deployment setup in hosting log: `hosting-progress-log.md:42-53,138-167`; runtime behavior UNVERIFIED — check on prod: `sudo systemctl is-active cosmetics-analyzer-worker`].
- Supabase already has the four storage buckets and `analysis_jobs` is attached to `supabase_realtime` [VERIFIED in hosting log: `hosting-progress-log.md:171-199`]. The user confirms the current hosting is clean and working; the old “Vercel in progress” note in the log is superseded.
- No end-to-end production result is being claimed yet. Phase 0 records the current system's first small upload/scrape baseline before any production mutation; §8 records the post-change RLS, security, large-upload, recovery, and reboot results.
- The production Git root is `Cosmetics_Media_Team` and the project is nested at `cosmetics-video-qc/` [VERIFIED in hosting log: `hosting-progress-log.md:23-38`]. Confirm the checkout before execution with `git rev-parse --show-toplevel`; all CI paths in this plan are written for the parent repository root. `[UNVERIFIED — check on prod: git rev-parse --show-toplevel]`

## 1. Scope and decisions table

Status values are only `Implement`, `Resolved`, or `Deferred`.

| ID | Status | Decision / implementation action | Revisit trigger or evidence |
|---|---|---|---|
| S1 | Implement | Enable RLS on every existing `public` table; revoke table, function, sequence, and `PUBLIC`/`anon`/`authenticated` access; grant application access only to `service_role`. | Phase 0 must first prove the worker and Vercel use the intended service-role path. |
| S2 | Implement | Keep API-key settings service-role-only and remove secret leakage from the GET response. | Verify no service-role key is returned by `/api/settings/keys`. |
| S3 | Implement | Require `ADMIN_OVERRIDE_KEY`; remove `cosmetics-media-admin-secret`; mask GET values; ignore blank, whitespace-only, `*`, and `•` POST values. | Rotate the new admin key in the dedicated rotation phase. |
| S4 | Implement | Add Edge Basic Auth middleware covering pages and `/api/*`, excluding only health/static/image/favicon paths. Fail closed when credentials are missing. | Production integration test must prove 401, health exemption, and spoofed-header rejection. |
| S5 | Implement | Ignore `.env*`, repair the malformed heartbeat ignore entry, inspect tracked secrets, and untrack them with operator-run Git commands. | `git ls-files | grep -iE '(^|/)\.env(\.|$)'` must return no secret files. |
| S6 | Implement | Rotate every secret in the archive and production, including Supabase, model, provider, Apify, admin, and Basic Auth credentials. | Rotation is not reversible; retain the old values only in the approved secret-revocation record. |
| S7 | Implement | Verify `frames`, `reports`, and `exports` contents; make all three private in a separate storage migration because the schema marks them public and code writes to none of them. | If an undiscovered consumer requires public access, stop and choose signed URLs or remove the bucket. |
| S8 | Implement | Raise the Next.js dependency floor to `^14.2.25`; retain the lockfile resolution and verify with `npm ls next`. | Revisit on the next supported Next.js security release. |
| S9 | Implement | Gate health `?simulate` behavior behind `NODE_ENV === "development"`. | Production `/api/health?simulate=...` must not simulate failure. |
| F1 | Implement | Preview and delete only duplicate rows sharing `(platform, ad_archive_id)`, keeping the oldest `captured_at` with `id` as tie-breaker, then add `UNIQUE (platform, ad_archive_id)` and use `.upsert(..., on_conflict="platform,ad_archive_id")`. | Abort if the preview or dedup count is not reconciled before the constraint. |
| F2 | Implement | Do not send `id` or `captured_at` in the ad upsert payload; update `last_seen_at` instead. | Verify an existing row keeps its UUID and first `captured_at`. |
| F3 | Implement | Replace scraper `print()` error swallowing with structured logger calls and propagate final errors into `scraper_runs`. | Production run must show `status=error` or `partial` with `error_msg`. |
| F4 | Implement | Add one canonical Python fingerprint helper, use it in live ingestion and backfill, and validate it against real dry-run URL shapes. Creative URLs discard volatile signatures; detail/snapshot URLs retain stable identifying parameters instead of blindly stripping the query. | Abort on any unintended merge, generic snapshot-URL collision, or unexplained ID instability. |
| F5 | Implement | Preserve supplied archive IDs; derive deterministic IDs from the shared fingerprint; skip and log rows for which text, creative URLs, and detail URL are all empty. | Monitor skipped count; revisit if the source begins supplying a stable ID. |
| F6 | Implement | Deduplicate each fetched batch before DB writes using `(platform, ad_archive_id)`. | Unit test must prove one write per key. |
| F7 | Implement | Create `competitor_ads_bak` once with plain `CREATE TABLE ... AS`; fail if it already exists; never truncate or overwrite it. Use a deterministic preview and no broad DELETE. | Restore from backup if the preview or migration is aborted; rollback can discard post-migration ads and requires a fresh post-migration backup. |
| F8 | Implement | Remove local `exec()` scraper launches from both competitor POST routes; queue once through Supabase. | Local development must not execute a second scraper process. |
| F9 | Implement | Compute top CTAs from the returned ads data and show the count; remove the static placeholder. | Revisit only if product requirements intentionally require fixed benchmark CTAs. |
| F10 | Implement | Treat `!res.ok` or a JSON `error` as a failed UI request; show the stale/connection banner after three failures. | Verify with forced 401/500 responses. |
| F11 | Resolved | Remove the stale `fallbackUsed` requirement. Preserve and test the actual `isLegacyFallback` field used by the report route. | If a separate false-alert path is found by search, add a new issue ID rather than reusing F11. |
| F12 | Implement | Make `_save_results_to_supabase()` retry and raise after the final failure, and wrap the entire post-claim lifecycle—video lookup, file resolution/download, `process_job`, persistence, and completion—in one owner-scoped `try/except/finally`. Any uncaught stage error marks the claimed job failed and runs guarded cleanup; `run_single()` raises after cleanup. | Inject a failure at every boundary and prove no claimed job remains `running`. |
| F13 | Resolved | The unnecessary warning is a symptom of F11/F12; it is resolved by explicit error propagation and accurate fallback naming. | Verify logs after the F12 failure test. |
| F14 | Implement | Add focused unit tests and quarantine production-touching integration tests. Pin Ruff to `0.16.8`, commit a narrow `ruff.toml` selecting only `E4`, `E7`, `E9`, and `F` with `E501` ignored, and manually clear the resulting 26 findings in a separate hygiene commit before behavioral hardening. Do not run broad `ruff --fix` or enable stricter rule families in this release. | Unit/isolated CI and the pinned classic lint baseline must pass without production credentials; stricter Ruff rules are a later dedicated PR. |
| F15 | Implement | At both batch update sites, persist `posts_added + ads_added` in the existing `posts_added` column; never report ads as zero. | Verify `scraper_runs.posts_added` after an ads run. |
| F16 | Implement | Add a stale scraper reaper for `queued` and `running` rows older than `max(2700, WORKER_SCRAPER_HARD_TIMEOUT_SEC + 300)` seconds; mark them `error` with an explanatory message. The sweep covers the API queued row, the batch row from `ingest_all_active_competitors`, and per-account rows created by `_log_run`; never rewrite terminal rows. | Start with the 3600-second scraper floor (3900-second reclaim threshold); revise only after at least five representative runs. |
| H1 | Implement | Add `analysis_jobs.attempts` in its own migration; identify workers as `{socket.gethostname()}-{boot_id_hex}-{pid}-{uuid}`. A row is healthy only when host and boot ID match and `/proc/<pid>` is the expected worker process that started no later than the job. Startup and cutoff-gated idle recovery use that identity. Automatic recovery never crosses hostnames; provide an operator-only dry-run/apply command for a confirmed retired host. | Revisit if worker ownership moves to containers/another PID namespace or queue volume requires more than one retry budget. |
| H2 | Implement | Delete only downloaded files inside `data/downloads`; remove exactly `<video_id>` and `<video_id>_fps{N}` frame directories under `FRAMES_DIR`; never delete `data/uploads`. Run the same best-effort guarded cleanup after success, ordinary failure, watchdog recovery, startup reclaim, and attempts-cap failure. | Disk-cleanup tests must prove all terminal/reclaim paths clean generated artifacts while an original file survives. |
| H3 | Implement | Provision swap and begin with a conservative high EC2 limit (`MemoryMax=1536M` on the verified 2 GiB host, with 512 MiB reserved for the OS). Do not derive it from the Phase 0 tiny upload. Measure the later `>4 MB` and `>50 MB` runs plus at least five representative jobs; tighten only after those results, and never below observed peak plus approved headroom. | Keep the generous limit if evidence is insufficient; any cgroup OOM blocks tightening and triggers capacity review. |
| H4 | Implement | Extend the process-killing hard deadline to video jobs and synchronous scraper runs; refresh `heartbeat_at` only on stage progress and ping progress once per scraped account; retain separate process/progress Healthchecks checks. | Start at 1800/3600-second floors; Phase 0 only verifies the baseline scrape is below the floor, while final measured values require at least five representative runs. |
| H5 | Implement | Take a full `pg_dump`, checksum it, then validate a `--schema=public` dump with `pg_restore --list`, a stop-on-error restore into a pgvector image matching the server major version, and row-count comparisons for `videos`, `analysis_jobs`, `competitor_ads`, and `competitor_posts`. Treat Supabase PITR as optional. | Stop if dump, checksum, schema restore, or row-count comparison fails; PITR absence alone is not a blocker. |
| H6 | Deferred | Monitor CloudWatch `CPUCreditBalance`; do not scale the single EC2 worker in this change. | Revisit when credits trend below the operator-approved threshold or queue latency grows. |
| H7 | Deferred | Keep one worker because current volume does not justify concurrent heavy jobs. | Revisit when queue depth or oldest-job age breaches the agreed SLO. |
| H8 | Implement | Keep the live EC2 checkout unchanged while its worker runs. Fetch and prepare migrations/backfill in a detached release worktree, drain/stop the service, then fast-forward live files to the exact SHA. Future `deploy.sh` follows pause → drain → stop → update → install → start; Vercel owns frontend deploys. | Never expose a live Python process to lazily imported new files or let `Restart=always` load code before its schema exists. |
| H9 | Implement | Execute the real 50 MB upload through the full pipeline and document the observed Supabase/Vercel limit and user-facing failure. | Revisit if the product requires larger videos. |
| H10 | Deferred | Leave the existing low-overhead Realtime decision unchanged; polling remains the current contract. | Revisit when polling load or stale UI reports become material. |
| H11 | Implement | Harden systemd with `network-online.target`, `PrivateTmp`, `NoNewPrivileges`, `ProtectSystem=full`; remove redundant `ReadWritePaths`. | `systemd-analyze verify` and reboot verification must pass. |
| H12 | Implement | Reboot EC2 in a quiet window after deployment and verify systemd restart, heartbeat, and a queued job. | Schedule only after H1/H2/H4 and rollback artifacts are ready. |

## 2. Explicit design decisions

| Decision | Choice | Rationale and required behavior |
|---|---|---|
| NULL-ID ads | Skip and log | Postgres `UNIQUE` does not conflict on `NULL`; inserting empty rows would grow forever. Ads with a nonempty canonical fingerprint receive a deterministic `ad_archive_id`; all-empty rows are skipped and counted in the scraper result/log. |
| Fingerprint | `compute_ad_fingerprint(competitor_name, platform, ad_text, creative_urls, ad_detail_url)` | Canonicalize text and URL scheme/host/path. For creative CDN URLs, drop volatile signature/tracking queries while retaining the identifying path. For Meta/detail/snapshot URLs, retain only sorted stable identity keys observed in the dry run (`id`, `ad_id`, `archive_id`, `story_fbid`, `fbid`); discard tracking/session keys. If the remaining detail URL has only a generic path such as an archive render endpoint and no identifying path segment or allowlisted parameter, omit that URL from the hash. Return `None` when text, canonical creative URLs, and identifying detail URL are all empty. Use the same helper live and in backfill; never use SQL `md5`. |
| `captured_at` | First-seen timestamp | Do not include `id` or `captured_at` in the upsert payload. Add `last_seen_at`, set it on every successful observation, and order the API by `last_seen_at DESC, captured_at DESC`. |
| Attempts | Transactional two-step reclaim | A first claim starts at `0`. Migration 008 adds service-role-only begin/adopt/finish RPCs. Begin compare-and-swaps `id`, running status, old owner, and attempts; increments server-side, moves to non-claimable `waiting/reclaim_cleanup`, and resets `progress_pct=0`. Zero rows means lost race and no cleanup. After cleanup, finish compare-and-swaps to `queued` below 3 or `failed` at 3 and again guarantees zero progress, preventing stale percentages. Startup/idle recovery resumes stale waiting rows. |
| Claimed-job exception boundary | No live-owner orphan | `run_daemon` records `active_job_id` immediately after claim and wraps every subsequent operation in `try/except/finally`. The except path uses an owner-scoped status update to mark the job failed, captures a bounded error, and performs guarded artifact cleanup. The finally path stops watchdog state and clears `active_job_id`. When the single-threaded loop is idle (`active_job_id is None`), any `running` row owned by the exact current `worker_id` is orphaned and enters transactional reclaim even though its process identity is live. |
| Job/scraper watchdog | One hard watchdog covers both workloads | A timer that keeps `heartbeat_at` fresh while `process_job()` is hung prevents reclaim. Keep stage progress as the only video heartbeat, ping once per scraper account, and terminate the worker when either the video or scraper deadline is exceeded; systemd restarts it and H1/F16 reclaim stale rows. |
| Reclaim cutoff | Floors first, measured values later | Initially set `WORKER_JOB_HARD_TIMEOUT_SEC=1800` and `WORKER_SCRAPER_HARD_TIMEOUT_SEC=3600`. The Phase 0 scrape must finish below 3600 seconds. After at least five successful representative production runs, let `S` be maximum video stage duration, `J` maximum total video duration, `A` maximum per-account scrape duration, and `R` maximum full scrape duration; update to `max(1800, J + 2*S)` and `max(3600, R + 2*A)`. Each reclaim cutoff is its hard timeout plus 300 seconds. Never infer final values from the single small baseline. |
| Dead-man | Hybrid, two checks, no job-heartbeat masking | A daemon process-liveness check pings Healthchecks every 60 seconds with a 120-second grace; it detects crashes/OOM but not a hung pipeline. A progress check is emitted only from the main loop/stage progress and once per scraper account with a 300-second period and grace `max(900, 2*R)`, where `R` is measured full-scraper duration. It detects a blocked scraper or missing stage progress. The hard watchdog handles a hung job; record each blind spot. |
| Stale scraper threshold | `max(2700, WORKER_SCRAPER_HARD_TIMEOUT_SEC + 300)` seconds, queued and running | `_process_pending_scrapers()` is synchronous and can block video claims. Start from the 3600-second scraper floor, so the initial stale threshold is 3900 seconds. The Phase 0 baseline scrape must finish below 3600 seconds; finalize only after at least five representative runs. |
| Middleware missing credentials | Fail closed | `NODE_ENV=production` also covers Vercel previews; missing `BASIC_AUTH_USER` or `BASIC_AUTH_PASSWORD` must return 503, not disable protection. The middleware code exempts only `pathname === '/api/health'`, not a prefix. |
| Deploy drain | Pause before counting, recheck after one poll interval, drain both queues | `deploy_gate pause` writes `settings.__system_worker_pause=true`; the runner checks it before scraper pickup and before video claim. After at least one 3-second poll interval, re-read the flag and count `analysis_jobs` in `running` plus `scraper_runs` in `running`; if either count or a new `started_at` appears, continue draining. On timeout, leave the flag set, return a paused/degraded health state, and ping the process/progress alert. |
| H2 cleanup | Downloads/frames on every exit/recovery path | Resolve paths and delete only paths under `downloads_dir`; remove exactly `FRAMES_DIR/<video_id>` and `FRAMES_DIR/<video_id>_fps{N}`. Invoke this idempotent helper after success, caught failure, startup/idle reclaim before requeue, and attempts-cap failure. A watchdog-killed process is cleaned by the replacement worker's startup reclaim. Never unlink the original local path returned by `_resolve_video_file()` and never touch `data/uploads`. |
| Buckets | Make `frames`, `reports`, and `exports` private | The schema creates them public [VERIFIED in code: `backend/db/supabase_schema.sql:12-20`], while repository search finds no writes to those buckets. Verify object usage first; use signed URLs or remove unused buckets if a consumer is discovered. |
| Same-video analyses | Do not add a racy check-then-insert 409 | `/api/analyze` creates random IDs unless the JSON caller supplies them [VERIFIED in code: `frontend/src/app/api/analyze/route.js:14-32`]. The current API therefore treats each submission as a new analysis; explicit JSON retries are allowed to fail through normal primary-key/database errors. Self-exclusion and per-attempt cleanup protect reruns without pretending a non-atomic 409 check is idempotency. |
| Ads duplicate freshness | Keep oldest identity row, copy newest mutable values | Before deleting duplicate rows, copy the newest row's mutable ad fields (`source`, text, format, CTA, publisher platforms, active state, dates, reach/spend/budget, country, creative URLs, detail URL) onto the oldest retained row. Preserve the oldest `captured_at` and identity fields. |
| Rerun side effects | Mitigate presenter writes; accept auditable usage rows | Presenter matching currently increments or inserts `presenter_clusters` and registers unmatched faces [VERIFIED in code: `backend/intelligence/presenter.py:81-143`]. Make registration/search idempotent and use upsert/update semantics for the cluster. `usage_events` has no idempotency key [VERIFIED in code: `backend/db/supabase_schema.sql:436-449`], so retain one cost record per real analysis attempt and monitor duplicates rather than silently deleting billing evidence. |
| Supabase integration tests | Explicit non-production opt-in only | Mark the entire `test_supabase_integration.py` module `supabase_integration` and module-skip it before importing `db.client` unless `--run-supabase-integration` is present. Require dedicated `SUPABASE_INTEGRATION_URL`/key variables for a disposable project, refuse the production URL/project ref, and never fall back to `backend/.env`. Standard local and CI commands both use `--ignore=backend/tests/test_supabase_integration.py -m "not supabase_integration"`. |
| Ruff baseline | Pinned classic rules only | Pin `ruff==0.16.8`. Add project `ruff.toml` with Python 3.11 target and `[lint] select = ["E4", "E7", "E9", "F"]`, `ignore = ["E501"]`. The known baseline is 26 findings after this selection: 23 unused imports, two unused variables, and the `query_stats.py` undefined `presenters`. Fix them manually in a standalone hygiene commit and require zero. Defer blind-except, import sorting, try/except/pass, and other stricter families to a later PR. |

## 3. Ordered execution sequence and gates

### Phase 0 — Pre-change production baseline and backup

**Entry check**

- Back up `backend/.env` on EC2 before any fetch/worktree creation or live-checkout update:

  ```bash
  sudo install -d -m 700 -o ubuntu -g ubuntu /home/ubuntu/deploy-backups/cosmetics-video-qc
  install -m 600 /home/ubuntu/Cosmetics_Media_Team/cosmetics-video-qc/backend/.env \
    "/home/ubuntu/deploy-backups/cosmetics-video-qc/backend.env.$(date -u +%Y%m%dT%H%M%SZ).bak"
  ```

  This path is outside the Git worktree. Never copy a secret backup under `Cosmetics_Media_Team/`.

- Check repository secrets before any pull or untracking:

  ```bash
  git ls-files | grep -iE '(^|/)\.env(\.|$)' || true
  git ls-files | grep -iE '(worker_heartbeat\.json|\.pem$|\.key$)' || true
  ```

- Establish the repository root before using any Git or CI path:

  ```bash
  git rev-parse --show-toplevel
  git -C /home/ubuntu/Cosmetics_Media_Team/cosmetics-video-qc rev-parse --show-toplevel
  ```

  The expected result is `/home/ubuntu/Cosmetics_Media_Team`; use `cosmetics-video-qc/backend` and `cosmetics-video-qc/frontend` in GitHub Actions and local repository commands. Stop if the checkout reports a different root and correct the deployment path before continuing.

- Confirm the actual EC2 worker and Vercel key roles without printing keys. For a local `.env` file, run:

  ```bash
  python3 - <<'PY'
  import base64, json, os
  for name in ("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"):
      token = os.getenv(name, "")
      role = "not-a-JWT-or-missing"
      if token.startswith("sb_secret_"):
          role = "new-format-secret"
      elif token.startswith("sb_publishable_"):
          role = "new-format-publishable"
      elif token.count(".") == 2:
          try:
              payload = token.split(".")[1] + "=" * (-len(token.split(".")[1]) % 4)
              role = json.loads(base64.urlsafe_b64decode(payload)).get("role", "missing-role")
          except Exception:
              role = "invalid-JWT"
      print(f"{name}: {role}")
  PY
  ```

  Run once with EC2 `backend/.env` loaded and once against the Vercel environment values. The service-role variable must report legacy `service_role` or `new-format-secret`; the browser-safe variable must report legacy `anon` or `new-format-publishable`. Do not paste key values into logs. `[UNVERIFIED — check on prod: run the command above after loading each actual environment.]`

- Confirm the fallback exists in code and is not relied upon by tests: `backend/db/client.py:19-22` falls back from `SUPABASE_SERVICE_ROLE_KEY` to `SUPABASE_ANON_KEY`.
- Confirm active bucket privacy and object counts in the Supabase dashboard; the repository schema currently makes only `videos` private.
- Check whether the frontend currently uses Supabase Realtime before RLS changes:

  ```bash
  rg -n '\.channel\(|\.subscribe\(' /home/ubuntu/Cosmetics_Media_Team/cosmetics-video-qc/frontend || true
  ```

  Repository search currently finds no `.channel(` or `.subscribe(` call [VERIFIED in current code by the command above], consistent with H10 polling. Re-run on the production checkout. If an `analysis_jobs` subscription is found, stop: either keep polling/server-mediated reads or design a narrowly scoped anon policy before Phase 1; do not silently break Realtime by applying service-role-only RLS.

**Read-only inventory and evidence**

```sql
SELECT status, count(*) FROM analysis_jobs GROUP BY status ORDER BY status;
SELECT platform, ad_archive_id, count(*)
FROM competitor_ads
WHERE ad_archive_id IS NOT NULL
GROUP BY platform, ad_archive_id
HAVING count(*) > 1
ORDER BY count(*) DESC;
SELECT count(*) AS null_archive_id_ads FROM competitor_ads WHERE ad_archive_id IS NULL;
SELECT count(*) AS all_empty_candidates
FROM competitor_ads
WHERE coalesce(trim(ad_text), '') = ''
  AND coalesce(creative_urls::text, '[]') IN ('[]', 'null', '')
  AND coalesce(trim(ad_detail_url), '') = '';
SELECT count(*) AS running_jobs,
       max(extract(epoch FROM (now() - heartbeat_at))) AS oldest_heartbeat_seconds
FROM analysis_jobs
WHERE status = 'running';
SELECT status, count(*) FROM scraper_runs GROUP BY status ORDER BY status;
```

- Capture the exact pre-007 security state outside the worktree before changing RLS or grants:

  ```bash
  SECURITY_BACKUP_DIR="/home/ubuntu/deploy-backups/cosmetics-video-qc/security-$(date -u +%Y%m%dT%H%M%SZ)"
  install -d -m 700 "$SECURITY_BACKUP_DIR"
  cd "$SECURITY_BACKUP_DIR"
  psql "$SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 <<'SQL'
\copy (SELECT n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, c.relacl::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','S') ORDER BY c.relkind,c.relname) TO 'relations-security.csv' CSV HEADER
\copy (SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args, p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' ORDER BY p.proname,args) TO 'function-acls.csv' CSV HEADER
\copy (SELECT nspname, nspacl::text FROM pg_namespace WHERE nspname='public') TO 'schema-acl.csv' CSV HEADER
\copy (SELECT defaclrole::regrole::text, defaclnamespace::regnamespace::text, defaclobjtype, defaclacl::text FROM pg_default_acl ORDER BY 1,2,3) TO 'default-acls.csv' CSV HEADER
\copy (SELECT * FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname) TO 'policies.csv' CSV HEADER
SQL
  sha256sum *.csv > SHA256SUMS
  ```

  Store this directory with the database dump. After the backend/SQL PR is pulled but before Phase 1, its new rollback generator consumes the still-current catalogs and these snapshots to create the exact down script. Policies are not changed by migration 007, but `policies.csv` is retained for verification. The static broad-grant rollback is not acceptable.

```bash
curl --fail-with-body -sS https://<production-host>/api/health
sudo systemctl status cosmetics-analyzer-worker --no-pager
ps -o pid,rss,etime,cmd -C python3 -C python
sudo systemd-cgtop --iterations=3 --depth=2
```

- Take a full database backup and checksum it:

  Run this in a declared quiet window with no upload, analysis, or competitor scrape in progress. Verify both running counts are zero immediately before the dump and again before capturing production row counts. First prove the database URL is reachable with `psql "$SUPABASE_DB_URL" -c 'SELECT 1'`. Supabase's direct database hostname can be IPv6-only; if EC2 has no working IPv6 route, use the approved Supabase session-pooler connection string or enable the required IPv4 add-on. Do not continue with an untested backup connection.

  ```bash
  set -euo pipefail
  export SUPABASE_DB_URL='operator-supplied-direct-postgres-url'
  pg_dump --format=custom --no-owner --no-privileges "$SUPABASE_DB_URL" \
    --file "supabase-pre-hardening-$(date -u +%Y%m%dT%H%M%SZ).dump"
  sha256sum supabase-pre-hardening-*.dump
  ```

- Validate the dump independently of plan tier:

  ```bash
  set -euo pipefail
  SERVER_PG_MAJOR=$(psql "$SUPABASE_DB_URL" -Atc "SHOW server_version" | cut -d. -f1)
  VECTOR_SCHEMA=$(psql "$SUPABASE_DB_URL" -Atc "SELECT extnamespace::regnamespace::text FROM pg_extension WHERE extname = 'vector'")
  test -n "$VECTOR_SCHEMA"
  export PGVECTOR_IMAGE="pgvector/pgvector:pg${SERVER_PG_MAJOR}"
  pg_dump --schema=public --format=custom --no-owner --no-privileges "$SUPABASE_DB_URL" \
    --file "supabase-public-pre-hardening.dump"
  pg_restore --list supabase-public-pre-hardening.dump > supabase-public-pre-hardening.toc
  docker run --rm -d --name cosmetics-pg-restore -e POSTGRES_PASSWORD=restore-only -p 55432:5432 "$PGVECTOR_IMAGE"
  export PGPASSWORD=restore-only
  until pg_isready -h 127.0.0.1 -p 55432 -U postgres; do sleep 2; done
  createdb -h 127.0.0.1 -p 55432 -U postgres restored_check
  psql postgresql://postgres:restore-only@127.0.0.1:55432/restored_check \
    -v ON_ERROR_STOP=1 -v vector_schema="$VECTOR_SCHEMA" <<'SQL'
SELECT format('CREATE SCHEMA IF NOT EXISTS %I', :'vector_schema') \gexec
SELECT format('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA %I', :'vector_schema') \gexec
SQL
  pg_restore --exit-on-error --clean --if-exists --no-owner \
    --dbname=postgresql://postgres:restore-only@127.0.0.1:55432/restored_check \
    supabase-public-pre-hardening.dump
  psql "$SUPABASE_DB_URL" -Atc "SELECT 'videos', count(*) FROM public.videos UNION ALL SELECT 'analysis_jobs', count(*) FROM public.analysis_jobs UNION ALL SELECT 'competitor_ads', count(*) FROM public.competitor_ads UNION ALL SELECT 'competitor_posts', count(*) FROM public.competitor_posts" | sort > production-row-counts.txt
  psql postgresql://postgres:restore-only@127.0.0.1:55432/restored_check -Atc "SELECT 'videos', count(*) FROM public.videos UNION ALL SELECT 'analysis_jobs', count(*) FROM public.analysis_jobs UNION ALL SELECT 'competitor_ads', count(*) FROM public.competitor_ads UNION ALL SELECT 'competitor_posts', count(*) FROM public.competitor_posts" | sort > restored-row-counts.txt
  diff -u production-row-counts.txt restored-row-counts.txt
  docker rm -f cosmetics-pg-restore
  ```

  Supabase PITR is an optional additional check, not a gate, because the current hosting plan may be on a tier without PITR. `[UNVERIFIED — check on prod: Supabase Dashboard → Project Settings → Database → Backups.]`
- After the dump, restore, row-count comparison, and quiet window have finished, reopen normal processing and run exactly two pre-change smoke checks:
  1. Upload one valid video smaller than 4 MB through the production Analyzer UI. Record timestamp, filename, job ID, final status, stage timings, report availability, and any user-visible/log error.
  2. Trigger one normal competitor scrape. Record timestamp, `scraper_runs` IDs/types/final statuses, duration, posts/ads counts, and any user-visible/log error. It must finish below the initial 3600-second scraper watchdog floor; otherwise raise the initial floor before deployment.
- The tiny upload's RSS is baseline evidence only. It must not be used to calculate `MemoryMax`; large-file evidence is collected after deployment.
- Preserve those IDs/results as the before-change comparison. Do not run the `>4 MB`, `>50 MB`, duplicate scrape, reclaim, middleware, or failure-injection tests until §8.

**Rollback:** Phase 0 makes no schema, configuration, credential, or code changes. The two smoke checks create normal application records; retain them as baseline evidence until post-change comparison, then remove only dedicated test data through normal application/database cleanup. Remove the local dump only if the retention policy requires it; preserve its checksum and backup record.

**Go/no-go:** Stop before any production mutation if the worker/Vercel role is not known, the database dump/checksum/scratch restore fails, either smoke check fails or remains stuck, or an active job is running during the planned migration. Diagnose and record a pre-existing baseline failure instead of mixing it with the hardening release. PITR absence alone does not block the change.

**Release sequencing gate:** Use two releases so a GitHub-connected Vercel project cannot deploy schema-dependent or fail-closed frontend code early. First inspect Vercel Project Settings → Git and record whether Production auto-deploy is enabled. Do not implement directly on EC2.

1. Before behavioral hardening, add pinned `ruff==0.16.8` and `cosmetics-video-qc/ruff.toml`, run only the selected classic rules, and manually clear the known 26 findings in a standalone hygiene commit. This commit includes the one-line `query_stats.py` fix described in §5. Do not apply broad auto-fixes or mix stricter lint families into this release.
2. Implement and locally test the remaining changes, separated into two reviewable PRs. The backend/SQL PR contains the hygiene commit, `backend/**`, migrations, canonical schema, backend tests, systemd/deploy files, root ignore/attributes hygiene, and corrected root CI workflow; it must not change any path under `cosmetics-video-qc/frontend/**`. Therefore `frontend/.env.example` and any tracked deletion of `frontend/.env.local` belong to the later frontend PR. The frontend PR contains all `frontend/**` runtime, dependency, environment-example/untracking, and frontend-test changes and remains unmerged through Phases 1–3.
3. Push the backend/SQL PR first. Its corrected workflow is the first CI run: confirm the integration suite is excluded, confirm Ruff resolves exactly to `0.16.8`, use only `ruff.toml`, fix any remaining classic-rule finding manually, rerun all checks, and require green CI before merge. This moves CI activation out of Phase 6.
4. Merge only the backend/SQL PR and record its merged SHA as `BACKEND_RELEASE_SHA`. Vercel may auto-build that commit, but the frontend subtree is unchanged, so no middleware or `last_seen_at` query is released.
5. Leave `/home/ubuntu/Cosmetics_Media_Team` completely untouched while the service is live. From that repository, fetch objects only and create a detached release worktree outside the live checkout:

   ```bash
   cd /home/ubuntu/Cosmetics_Media_Team
   git fetch origin
   export RELEASE_WT="/home/ubuntu/releases/Cosmetics_Media_Team-${BACKEND_RELEASE_SHA}"
   install -d -m 700 /home/ubuntu/releases
   git worktree add --detach "$RELEASE_WT" "$BACKEND_RELEASE_SHA"
   test "$(git -C "$RELEASE_WT" rev-parse HEAD)" = "$BACKEND_RELEASE_SHA"
   ```

   `git fetch` may update Git metadata but must not modify files visible to the running worker. Do not copy `backend/.env` into the release worktree; source the live file only in the one-shot shell. Run the rollback generator from the release worktree with `PYTHONPATH="$RELEASE_WT/cosmetics-video-qc/backend"`, write its output under the Phase 0 security-backup directory, review it against the CSVs, and add it to `SHA256SUMS`. The database security state must still match the snapshot.
6. Apply Phase 1 from `RELEASE_WT`, drain and stop the worker, and run Phase 2 migrations/backfill from `RELEASE_WT`. Only after the service is confirmed inactive may Phase 3 fast-forward the live checkout to `BACKEND_RELEASE_SHA`, install it, and restart the service. Because the live files stay old until the stop, a crash or `Restart=always` restart before Phase 3 still loads the old schema-compatible code.
7. Before merging the frontend PR, complete the Phase 4 Vercel environment gate and confirm migration 010 is present. Push/rebase the frontend PR, require its backend and frontend CI checks to pass, and only then merge it. Record the merged SHA as `FRONTEND_RELEASE_SHA`. If Vercel Production auto-deploy is enabled, that merge is the deployment trigger; otherwise deploy/promote `FRONTEND_RELEASE_SHA` manually. Verify the resulting Vercel deployment reports that source SHA.
8. Run the post-change production tests in §8. A full EC2 instance reboot is not the deployment mechanism; perform it only later in Phase 6 after the worker-service restart and production checks pass.

### Phase 1 — RLS lockdown (`S1`, `S2`)

**Entry:** Phase 0 role and smoke checks pass, a verified backup exists, and backend release steps 1–5 in the sequencing gate are complete. The live checkout remains on the old commit and the frontend PR is still unmerged.
**Action:** Run `migration_007_rls_lockdown.sql` from `RELEASE_WT`; do not alter the live checkout. Because the application uses server-side service-role access and does not use Supabase Auth, do not blanket-grant `authenticated`. Verify the signed-URL upload path after lockdown; the browser currently calls `uploadToSignedUrl` with the anon-key client [VERIFIED in code: `frontend/src/app/analyzer/page.jsx:211`].
**Verification:** Anonymous table select, insert, and RPC must return permission denied; service-role health and signed upload must still work. Before Phase 2 stops the old worker process, submit one valid `<4 MB` video through the production UI and require the job to be claimed and completed with its report/findings available. Record the job ID and worker logs; this proves the post-RLS service-role claim/write path rather than inferring it from health.
**Rollback:** Run the migration 007 down script in §4.
**Go/no-go:** Stop and run the RLS down script if the worker cannot claim a job, Vercel cannot read the health path, or signed upload fails.

### Phase 2 — Attempts and ads data protection (`H1`, `F1–F7`, `S7`)

**Entry:** RLS verification passes, `RELEASE_WT` is pinned to `BACKEND_RELEASE_SHA`, the live checkout is still old, the frontend PR remains unmerged, and the backup checksum is recorded. Wait until both `analysis_jobs` and `scraper_runs` have zero running rows, then stop `cosmetics-analyzer-worker`, require `systemctl is-active` to report inactive/failed, and recheck both counts. With `Restart=always`, use `systemctl stop`; the service must remain stopped throughout Phase 2. The deploy pause code is not active yet, so this stop prevents inserts between preview and constraint creation.
**Action order:**

Run every SQL file and Python module in this phase from `RELEASE_WT`; use the live checkout only as the source of the external `.env` and existing venv while the service is stopped.

1. Run `migration_008_job_attempts.sql`.
2. Create `competitor_ads_bak` exactly once, before backfill, and fail if it already exists:

   ```sql
   CREATE TABLE public.competitor_ads_bak AS TABLE public.competitor_ads;
   ALTER TABLE public.competitor_ads_bak ENABLE ROW LEVEL SECURITY;
   REVOKE ALL ON public.competitor_ads_bak FROM anon, authenticated, PUBLIC;
   GRANT ALL ON public.competitor_ads_bak TO service_role;
   SELECT count(*) AS backup_rows FROM public.competitor_ads_bak;
   ```

   Never use `IF NOT EXISTS`, `TRUNCATE`, or refill this backup.
3. On EC2, use the existing Python 3.11 venv and source only the live `backend/.env`, but execute the module from the detached release worktree; do not run the backfill with the anon key and do not change the live checkout:

   ```bash
   source /home/ubuntu/Cosmetics_Media_Team/cosmetics-video-qc/venv/bin/activate
   set -a; source /home/ubuntu/Cosmetics_Media_Team/cosmetics-video-qc/backend/.env; set +a
   PYTHONPATH="$RELEASE_WT/cosmetics-video-qc/backend" \
     python -m competitors.backfill_ad_ids --dry-run
   ```

   The command must print counts and non-secret IDs only. Run the write mode only after the preview gate passes.
4. Review the dry-run output together with the SQL preview; it must include intended changes, collision groups, all-empty rows, existing duplicate `(platform, ad_archive_id)` groups, and sanitized representative creative/detail URL shapes without writing secrets or full tracking tokens. Specifically inspect Meta `ad_snapshot_url`/`ad_detail_url` rows where identity is carried in query parameters.
5. Abort if different allowlisted ad IDs collapse to one fingerprint, tracking-only changes alter identity, a generic non-identifying snapshot URL contributes to the hash, any proposed merge differs in canonical text/URL content, any all-empty row receives a synthetic ID, or counts cannot be reconciled.
6. Run the backfill write mode; all-empty rows remain `NULL` and are not deleted.
7. Preview the exact duplicate deletion that will precede the unique constraint:

   ```sql
   WITH ranked AS (
     SELECT id, platform, ad_archive_id, captured_at,
            row_number() OVER (
              PARTITION BY platform, ad_archive_id
              ORDER BY captured_at ASC, id ASC
            ) AS rn
     FROM public.competitor_ads
     WHERE ad_archive_id IS NOT NULL
   )
   SELECT platform, ad_archive_id, count(*) AS duplicate_rows,
          min(captured_at) AS retained_captured_at
   FROM ranked
   WHERE rn > 1
   GROUP BY platform, ad_archive_id
   ORDER BY duplicate_rows DESC;
   ```

   Confirm every deleted row is only a duplicate key row and that the retained row is the oldest timestamp, with UUID `id` as tie-breaker. The migration must copy the newest duplicate's mutable fields onto the retained row before deletion so newer `is_active`, reach, spend, dates, creative URLs, and text are not silently lost.
8. Run `migration_009_ads_dedup.sql`, which copies newest mutable fields onto the oldest retained row, deletes only the previewed duplicate rows, and then adds the constraint.
9. Run `migration_010_ads_last_seen.sql`.
10. Perform the bucket object audit, then run `migration_011_storage_buckets_private.sql` as a separate decision.
11. Run `migration_012_scraper_worker_ownership.sql` before restarting the worker.

**Verification:** Scrape the same competitor twice; the second run must not create a second row for any fingerprintable ad. Check archive IDs, `captured_at`, `last_seen_at`, skipped NULL count, and `scraper_runs`.
**Rollback:** Restore ads from `competitor_ads_bak` using the migration 009 down script only after taking a fresh post-migration backup; this rollback truncates `competitor_ads` and therefore discards ads scraped after the migration. Restore bucket public flags only if the privacy change breaks a verified consumer.
**Go/no-go:** Stop on any unintended merge, failed unique constraint, row-count mismatch, or unexpected public bucket dependency.

### Phase 3 — Worker, scraper, and filesystem hardening (`F3`, `F5`, `F6`, `F8`, `F12`, `F15`, `F16`, `H2–H4`, `H8`, `H11`)

**Entry:** Phases 1–2 pass, the new schema is visible through the service-role client, `RELEASE_WT` still resolves to `BACKEND_RELEASE_SHA`, and the worker remains stopped.
**Action:** Require a clean live worktree (ignored `.env` allowed), then fast-forward the live checkout to exactly `BACKEND_RELEASE_SHA` while the service is stopped; abort if it would merge, overwrite local files, or land on another SHA. Install dependencies from the committed lockfile, install/verify the updated systemd unit, and only then start `cosmetics-analyzer-worker`. Retain the detached worktree until post-deploy rollback gates pass. Remove the unconditional active-job keepalive. Use the initial 1800/3600-second watchdog floors, stage progress as the only video heartbeat, progress once per scraper account, and let systemd restart the worker after either watchdog terminates a hung process. Generate worker IDs as `{socket.gethostname()}-{boot_id_without_hyphens}-{pid}-{uuid}`. For video and scraper recovery, a different boot ID proves an old process even if its PID was recycled. On the current boot, convert `/proc/<pid>/stat` field 22 from clock ticks since boot using `/proc/stat` `btime` and `os.sysconf('SC_CLK_TCK')`; treat the process as the original owner only when its command line matches the configured worker entrypoint and its computed UTC start is no later than `started_at + 60 seconds`. The tolerance covers database/host clock skew. A mismatched command or later process is recycled/unrelated and must not block recovery. Malformed/unreadable IDs require the heartbeat cutoff, and the periodic idle video sweep is always cutoff-gated. Set the queued scraper row's `worker_id` atomically at pickup, pass that ID into `ingest_all_active_competitors`, and write it on the running batch and per-account rows too. Reclaim cleanup must remove, per attempt:

```bash
cd /home/ubuntu/Cosmetics_Media_Team
test -z "$(git status --porcelain --untracked-files=no)"
git merge --ff-only "$BACKEND_RELEASE_SHA"
test "$(git rev-parse HEAD)" = "$BACKEND_RELEASE_SHA"
```

- `findings` and `reports` by `job_id`;
- `prediction_runs` by `job_id` and `run_type = 'automated_post_qc'` (its child rows cascade; the `job_id` FK is `ON DELETE SET NULL`);
- `content_features` and `content_embeddings` where `post_id = str(video_id)` and `post_type = 'analyzed_video'` [VERIFIED in code: `backend/worker/orchestrator.py:410-429`].
- downloaded files under the configured downloads root and exact frame directories for that video. Run this guarded cleanup before every requeue and cap failure; startup recovery cleans artifacts left by a watchdog-killed process. Never remove the original upload.

Automatic recovery leaves every different-host row untouched. If an EC2 host is permanently replaced, pause the active worker—or stop it if the currently loaded runner does not yet support the pause flag—and use the audited operator command below. It must reject the current hostname, list exact affected rows in dry-run mode, require the old hostname again as confirmation, route video rows through normal attempts/cleanup semantics, and mark old-host running scraper rows `error`:

```bash
PYTHONPATH=backend python -m worker.recovery_cli force-reclaim-host \
  --hostname '<retired-socket.gethostname-value>' --dry-run
PYTHONPATH=backend python -m worker.recovery_cli force-reclaim-host \
  --hostname '<retired-socket.gethostname-value>' \
  --confirm-host '<retired-socket.gethostname-value>' --apply
```

Re-query both running queues before resuming deployment. Never force-reclaim a host that is reachable or may still run a worker.

Wrap the complete body after `claim_next_job()` in one owner-scoped exception boundary. Set `active_job_id` immediately; failures in video lookup, `_resolve_video_file`, `process_job`, result persistence, or completion must mark that owned row `failed` and run cleanup, and `finally` must cancel watchdog state and clear `active_job_id`. At the start of every idle loop, if `active_job_id is None`, treat any `running` row whose `worker_id` exactly equals this process's worker ID as an orphan left by an earlier escaped exception. Move all retry transitions through the migration 008 begin/adopt/finish RPCs; zero-row responses mean lost race and prohibit cleanup. Stale `waiting/reclaim_cleanup` rows must be adopted and completed before claiming new work.

Add self-exclusion to `SimilarityEngine.check_duplicate_in_db()` and the novelty reads. The current reads have no self-exclusion [VERIFIED in code: `backend/intelligence/similarity.py:72-89` and `backend/worker/orchestrator.py:363-390`].
For H3, verify the host really has 2 GiB RAM, provision the planned 2 GiB swap file, and start with `MemoryMax=1536M`, reserving 512 MiB for Ubuntu and system services. Do not calculate this limit from the Phase 0 tiny upload:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

Keep the provisional 1536 MiB limit through the `>4 MB` and `>50 MB` tests. Record `memory.current`, `memory.peak`, swap use, and OOM counters for at least five representative jobs. Only Phase 6 may tighten the limit, and only to observed maximum peak plus approved headroom; never tighten after an OOM or from the tiny baseline.
**Verification:** Inject failures in lookup, file resolution, processing, persistence, and completion; none may leave a claimed row running. Verify idle recovery of an orphan bearing the exact current worker ID. Race two reclaim callers and prove only one begin RPC wins/increments, the loser performs no cleanup, the row cannot be claimed while `waiting`, and a stale waiting row is adopted after restart. Also verify old-boot reclaim despite a recycled live PID, process-start conversion at ±60-second boundaries, attempts 0/1/2 and cap 3, real worker non-reclaim, unrelated-PID recovery, old-host CLI, all cleanup paths, hard deadline, and scraper ownership/recovery.
**Rollback:** Stop the worker, reinstall the previous unit/code revision, and restore the prior database schema only if required; see §9.
**Go/no-go:** Do not continue if a save failure reports `completed`, a reclaim can delete `data/uploads`, a healthy job is requeued, or the unit fails `systemd-analyze verify`.

### Phase 4 — Frontend security and UX (`S3`, `S4`, `S8`, `S9`, `F9`, `F10`, `F11`)

**Entry:** Worker and database verification passes; migration 010 is confirmed present. Confirm Vercel Production auto-deploy state and set `BASIC_AUTH_USER`, `BASIC_AUTH_PASSWORD`, and the new `ADMIN_OVERRIDE_KEY` in Production and Preview before merging any middleware code. Verify the variables are attached to the intended environments without printing values.
**Action:** In the still-unmerged frontend PR, add thin Edge-safe middleware; move Basic Auth decision logic into `frontend/src/lib/basicAuth.js` with no Next or alias imports; move key masking/filtering into `frontend/src/lib/settingsKeyPolicy.js`; upgrade Next; fix settings-key masking and dirty-only POST; remove local scraper `exec()`; fix response handling and health simulation. Matcher may broadly select candidate paths, but middleware must exempt only when `request.nextUrl.pathname === '/api/health'`, not for `/api/health-anything`, plus static/image/favicon paths. Parse Basic Auth by splitting on the first colon; compare hashed values with a manual constant-time loop; do not use Node-only `Buffer` or `timingSafeEqual`. Do not claim that stripping `x-middleware-subrequest` fixes CVE-2025-29927; the dependency upgrade is the fix. Rebase on the backend release, run local tests and PR CI, then merge; let verified Vercel auto-deploy run or manually promote the exact merged frontend commit if auto-deploy is disabled.
**Verification:** Test the pure libraries with Node; use `next start` only for middleware wiring. Test `settings/route.js` and `settings/competitors/route.js` because middleware is their only guard [VERIFIED in code: `frontend/src/app/api/settings/route.js:100-234` and `frontend/src/app/api/settings/competitors/route.js:93-258`]. Confirm the Vercel Production deployment source is `FRONTEND_RELEASE_SHA` before testing production routes.
**Rollback:** Vercel Instant Rollback, then restore prior dependency lockfile only after confirming the security exposure is accepted for the rollback window.
**Go/no-go:** Stop if missing credentials fail open, a spoofed header bypasses auth, `/api/health` is blocked, or any server environment value is returned by the keys route.

### Phase 5 — Secret rotation (`S6`)

**Entry:** New code is deployed and verified behind the old credentials; operators have a secure secret store and the full list in §6.
**Action:** Rotate in the order in §6 to minimize the Vercel/EC2 gap.
**Verification:** Run service-role health, worker claim, one model-backed analysis, one Apify scrape, one music lookup, Face++ presenter flow, settings-key auth, and Basic Auth.
**Rollback:** Key rotation is not reversible; if a new key fails, issue a new replacement value and redeploy rather than restoring revoked credentials.
**Go/no-go:** Stop only the affected capability and revoke the failed new credential; do not reintroduce archive secrets.

### Phase 6 — Final production verification (`F14`, `H5`, `H9`, `H12`)

**Entry:** Phases 0–5 pass, both release SHAs are recorded, and no rollback gate is active.
**Action:** CI was activated and made green before the backend merge, then rerun for the frontend PR. Confirm both merged SHAs have green required checks, execute the production verification table in §8, compare the small upload/scrape with the Phase 0 baseline, and review memory evidence from the `>4 MB`, `>50 MB`, and at least five representative runs. Keep `MemoryMax=1536M` unless the evidence supports a safe adjustment; any tightening requires observed peak plus documented headroom and a fresh large-file test. Only then schedule the reboot.
**Verification:** After reboot, systemd restarts the worker, the heartbeat updates, `/api/health` is healthy, and a queued analysis completes.
**Rollback:** Reinstall the prior unit/code revision and use Vercel Instant Rollback if the reboot exposes a deploy issue.
**Go/no-go:** Close the change only after all required IDs are either verified or explicitly deferred in §1.

## 4. Migration SQL and matching down scripts

### `backend/db/migration_007_rls_lockdown.sql` — `S1`, `S2`

```sql
BEGIN;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated, PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, PUBLIC;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

DO $$
DECLARE owner_name name;
BEGIN
  FOR owner_name IN
    SELECT DISTINCT tableowner::name
    FROM pg_tables
    WHERE schemaname = 'public'
      AND NOT pg_has_role(current_user, tableowner, 'MEMBER')
  LOOP
    RAISE NOTICE 'Skipping default privileges for non-member table owner %', owner_name;
  END LOOP;
  FOR owner_name IN
    SELECT rolname::name
    FROM pg_roles
    WHERE rolname IN ('postgres', 'supabase_admin')
      AND NOT pg_has_role(current_user, rolname, 'MEMBER')
  LOOP
    RAISE NOTICE 'Skipping default privileges for non-member role %', owner_name;
  END LOOP;
  FOR owner_name IN
    SELECT DISTINCT tableowner::name
    FROM pg_tables
    WHERE schemaname = 'public'
      AND pg_has_role(current_user, tableowner, 'MEMBER')
    UNION
    SELECT 'postgres'::name
    WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres')
      AND pg_has_role(current_user, 'postgres', 'MEMBER')
    UNION
    SELECT 'supabase_admin'::name
    WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin')
      AND pg_has_role(current_user, 'supabase_admin', 'MEMBER')
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated, PUBLIC', owner_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated, PUBLIC', owner_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated, PUBLIC', owner_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON TABLES TO service_role', owner_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role', owner_name);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role', owner_name);
  END LOOP;
END $$;

-- Prove the default privileges themselves protect objects created after this migration.
-- There must be no object-specific REVOKE or GRANT between CREATE and these assertions.
CREATE TABLE public.__rls_lockdown_scratch(id INTEGER);
DO $$
BEGIN
  IF has_table_privilege('anon', 'public.__rls_lockdown_scratch', 'SELECT') THEN
    RAISE EXCEPTION 'anon still has SELECT on scratch table';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.__rls_lockdown_scratch', 'SELECT') THEN
    RAISE EXCEPTION 'service_role lacks SELECT on scratch table';
  END IF;
END $$;
ALTER TABLE public.__rls_lockdown_scratch ENABLE ROW LEVEL SECURITY;
DROP TABLE public.__rls_lockdown_scratch;

COMMIT;
```

**Down / rollback:**

There is deliberately no static broad-grant down script. After creating `RELEASE_WT` in release gate step 5 and before migration 007, run its `backend/db/generate_007_rollback.py` against production and produce the reviewed, checksummed `migration_007.down.sql` outside both worktrees. That transaction restores exact pre-change table/sequence/function/schema grants, grant options, owner-specific default ACLs, and per-table `ENABLE`/`DISABLE` plus `FORCE`/`NO FORCE ROW LEVEL SECURITY` state for only the objects/roles touched by the up migration. Execute that generated artifact with `psql -X -v ON_ERROR_STOP=1 -f migration_007.down.sql`, then compare live catalogs to the Phase 0 CSVs. Abort rollback if the artifact/checksum is unavailable; use the verified database backup instead of guessing grants.

### `backend/db/migration_008_job_attempts.sql` — `H1`

```sql
BEGIN;
ALTER TABLE public.analysis_jobs
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.analysis_jobs
  DROP CONSTRAINT IF EXISTS analysis_jobs_attempts_check;
ALTER TABLE public.analysis_jobs
  ADD CONSTRAINT analysis_jobs_attempts_check CHECK (attempts BETWEEN 0 AND 3);
CREATE INDEX IF NOT EXISTS idx_analysis_jobs_reclaim
  ON public.analysis_jobs(status, heartbeat_at, attempts);

CREATE OR REPLACE FUNCTION public.begin_reclaim_processing_job(
  p_job_id UUID,
  p_expected_worker_id TEXT,
  p_expected_attempts INTEGER,
  p_recovery_worker_id TEXT
) RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_jobs AS j
  SET status = 'waiting',
      current_stage = 'reclaim_cleanup',
      progress_pct = 0,
      attempts = j.attempts + 1,
      worker_id = p_recovery_worker_id,
      heartbeat_at = now(),
      updated_at = now()
  WHERE j.id = p_job_id
    AND j.status = 'running'
    AND j.worker_id = p_expected_worker_id
    AND j.attempts = p_expected_attempts
    AND j.attempts < 3
  RETURNING j.*;
END $$;

CREATE OR REPLACE FUNCTION public.adopt_waiting_reclaim(
  p_job_id UUID,
  p_expected_worker_id TEXT,
  p_expected_attempts INTEGER,
  p_recovery_worker_id TEXT
) RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_jobs AS j
  SET worker_id = p_recovery_worker_id, heartbeat_at = now(), updated_at = now()
  WHERE j.id = p_job_id
    AND j.status = 'waiting'
    AND j.current_stage = 'reclaim_cleanup'
    AND j.worker_id = p_expected_worker_id
    AND j.attempts = p_expected_attempts
  RETURNING j.*;
END $$;

CREATE OR REPLACE FUNCTION public.finish_reclaim_processing_job(
  p_job_id UUID,
  p_recovery_worker_id TEXT,
  p_expected_attempts INTEGER
) RETURNS SETOF public.analysis_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_jobs AS j
  SET status = CASE WHEN j.attempts >= 3 THEN 'failed' ELSE 'queued' END,
      current_stage = CASE WHEN j.attempts >= 3 THEN 'failed' ELSE 'queued' END,
      progress_pct = 0,
      worker_id = NULL,
      heartbeat_at = NULL,
      started_at = CASE WHEN j.attempts >= 3 THEN j.started_at ELSE NULL END,
      completed_at = CASE WHEN j.attempts >= 3 THEN now() ELSE NULL END,
      error_message = CASE WHEN j.attempts >= 3 THEN 'Retry limit reached during orphan recovery' ELSE NULL END,
      updated_at = now()
  WHERE j.id = p_job_id
    AND j.status = 'waiting'
    AND j.current_stage = 'reclaim_cleanup'
    AND j.worker_id = p_recovery_worker_id
    AND j.attempts = p_expected_attempts
  RETURNING j.*;
END $$;

REVOKE ALL ON FUNCTION public.begin_reclaim_processing_job(UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.adopt_waiting_reclaim(UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_reclaim_processing_job(UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_reclaim_processing_job(UUID, TEXT, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.adopt_waiting_reclaim(UUID, TEXT, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_reclaim_processing_job(UUID, TEXT, INTEGER) TO service_role;
COMMIT;
```

**Down / rollback:**

```sql
BEGIN;
DROP FUNCTION IF EXISTS public.finish_reclaim_processing_job(UUID, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.adopt_waiting_reclaim(UUID, TEXT, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.begin_reclaim_processing_job(UUID, TEXT, INTEGER, TEXT);
DROP INDEX IF EXISTS public.idx_analysis_jobs_reclaim;
ALTER TABLE public.analysis_jobs DROP CONSTRAINT IF EXISTS analysis_jobs_attempts_check;
ALTER TABLE public.analysis_jobs DROP COLUMN IF EXISTS attempts;
COMMIT;
```

### `backend/db/migration_009_ads_dedup.sql` — `F1`, `F2`, `F4`, `F5`, `F6`, `F7`

> **SUPERSEDED — DO NOT IMPLEMENT OR COPY THIS SQL.** The authoritative migration
> decision and requirements are in C0 and C1.2. If 009 is applied or uncertain, leave
> it unchanged and implement reviewed migration 013. If it is proven unapplied, replace
> it only through the C1.2 review/test gate.

Create `competitor_ads_bak` and run the Python backfill before this migration. This migration must not create, truncate, or refill the backup.

```sql
BEGIN;
WITH ranked AS (
  SELECT id, platform, ad_archive_id,
         row_number() OVER (
           PARTITION BY platform, ad_archive_id
           ORDER BY captured_at ASC, id ASC
         ) AS retain_rn,
         row_number() OVER (
           PARTITION BY platform, ad_archive_id
           ORDER BY captured_at DESC, id DESC
         ) AS newest_rn
  FROM public.competitor_ads
  WHERE ad_archive_id IS NOT NULL
), retained AS (
  SELECT * FROM ranked WHERE retain_rn = 1
), newest AS (
  SELECT * FROM ranked WHERE newest_rn = 1
)
UPDATE public.competitor_ads AS keep
SET source = fresh.source,
    ad_text = fresh.ad_text,
    ad_format = fresh.ad_format,
    cta_text = fresh.cta_text,
    publisher_platforms = fresh.publisher_platforms,
    is_active = fresh.is_active,
    start_date = fresh.start_date,
    end_date = fresh.end_date,
    reach_estimate = fresh.reach_estimate,
    spend_range = fresh.spend_range,
    budget_tier = fresh.budget_tier,
    country_captured = fresh.country_captured,
    creative_urls = fresh.creative_urls,
    ad_detail_url = fresh.ad_detail_url
FROM retained r
JOIN newest n ON n.platform = r.platform AND n.ad_archive_id = r.ad_archive_id
JOIN public.competitor_ads fresh ON fresh.id = n.id
WHERE keep.id = r.id AND r.id <> n.id;

WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY platform, ad_archive_id
           ORDER BY captured_at ASC, id ASC
         ) AS rn
  FROM public.competitor_ads
  WHERE ad_archive_id IS NOT NULL
), deleted AS (
  DELETE FROM public.competitor_ads a
  USING ranked r
  WHERE a.id = r.id AND r.rn > 1
  RETURNING a.id
)
SELECT count(*) AS deleted_duplicate_rows FROM deleted;

ALTER TABLE public.competitor_ads
  ADD CONSTRAINT uq_competitor_ads_platform_archive
  UNIQUE (platform, ad_archive_id);
COMMIT;
```

**Down / rollback:**

```sql
BEGIN;
ALTER TABLE public.competitor_ads
  DROP CONSTRAINT IF EXISTS uq_competitor_ads_platform_archive;
TRUNCATE TABLE public.competitor_ads;
INSERT INTO public.competitor_ads (
  id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format,
  cta_text, publisher_platforms, is_active, start_date, end_date,
  reach_estimate, spend_range, budget_tier, country_captured, creative_urls,
  ad_detail_url, captured_at
)
SELECT
  id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format,
  cta_text, publisher_platforms, is_active, start_date, end_date,
  reach_estimate, spend_range, budget_tier, country_captured, creative_urls,
  ad_detail_url, captured_at
FROM public.competitor_ads_bak;
COMMIT;
```

The down script deliberately loses every ad scraped after the backup. Take a fresh post-migration backup before using it, and do not drop `competitor_ads_bak` until the post-deploy retention window and two stable scrape checks pass.

### `backend/db/migration_010_ads_last_seen.sql` — `F2`

```sql
BEGIN;
ALTER TABLE public.competitor_ads
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
UPDATE public.competitor_ads SET last_seen_at = captured_at WHERE last_seen_at IS NULL;
ALTER TABLE public.competitor_ads
  ALTER COLUMN last_seen_at SET DEFAULT NOW(),
  ALTER COLUMN last_seen_at SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_competitor_ads_last_seen
  ON public.competitor_ads(last_seen_at DESC, captured_at DESC);
COMMIT;
```

**Down / rollback:**

```sql
BEGIN;
DROP INDEX IF EXISTS public.idx_competitor_ads_last_seen;
ALTER TABLE public.competitor_ads DROP COLUMN IF EXISTS last_seen_at;
COMMIT;
```

### `backend/db/migration_011_storage_buckets_private.sql` — `S7`

Run only after the production object/consumer audit.

```sql
BEGIN;
UPDATE storage.buckets
SET public = false
WHERE id IN ('frames', 'reports', 'exports');
COMMIT;
```

**Down / rollback:**

```sql
BEGIN;
UPDATE storage.buckets
SET public = true
WHERE id IN ('frames', 'reports', 'exports');
COMMIT;
```

### `backend/db/migration_012_scraper_worker_ownership.sql` — `F16`, `H4`, `H8`

```sql
BEGIN;
ALTER TABLE public.scraper_runs
  ADD COLUMN IF NOT EXISTS worker_id TEXT;
CREATE INDEX IF NOT EXISTS idx_scraper_runs_worker_recovery
  ON public.scraper_runs (status, worker_id, started_at)
  WHERE status = 'running';
COMMIT;
```

**Down / rollback:**

```sql
BEGIN;
DROP INDEX IF EXISTS public.idx_scraper_runs_worker_recovery;
ALTER TABLE public.scraper_runs DROP COLUMN IF EXISTS worker_id;
COMMIT;
```

## 5. Per-file implementation list

| Path | Exact change | Why / IDs |
|---|---|---|
| `backend/competitors/ad_fingerprint.py` | Add canonical `compute_ad_fingerprint(...)` and URL helpers. Normalize text/scheme/host/path; strip volatile creative-URL signatures; retain sorted allowlisted identity parameters on detail/snapshot URLs; return no URL component for a generic path with no identity; return `None` for fully empty canonical input; hash deterministically. | Shared identity without Meta snapshot collisions; `F4`, `F5`, `F6`. |
| `backend/competitors/ingest_competitor.py:61-93` | Replace `.insert()` with conflict upsert; preserve supplied archive IDs; derive missing IDs; skip/log `None`; omit `id`/`captured_at`; send `last_seen_at`; deduplicate the batch; use logger and return skipped/error counts. Update batch finalization to persist total posts + ads. | `F1–F6`, `F15`. |
| `backend/competitors/backfill_ad_ids.py` | Add dry-run/write modes using the shared helper; report collision groups, null rows, changed rows, and abort on unsafe merges; never SQL-hash or delete text-less rows. | `F4`, `F5`, `F7`. |
| `backend/competitors/ingest_competitor.py:321-334` | Accept the active `worker_id` in `ingest_all_active_competitors`; store it when creating the running batch row and every per-account `_log_run` row; update the batch row with `posts_added + ads_added`; include `ads_added` in structured logs/error details if the schema does not gain a new column. | Complete scraper ownership and totals; `F15`, `F16`, `H8`. |
| `backend/worker/runner.py:229-261` | Remove duplicate direct scraper execution dependency; atomically set the queued `scraper_runs.worker_id` at pickup and pass it into `ingest_all_active_competitors`. For startup scraper recovery, use the same exact-host/PID-liveness rules as video jobs: close confirmed-dead owners, leave live local and other-host owners untouched, and require the age cutoff for malformed/uncheckable IDs. Add the age-based stale queued/running reaper using `max(2700, WORKER_SCRAPER_HARD_TIMEOUT_SEC + 300)`; update the queued row with total posts + ads; propagate errors and finish rows consistently. Add progress-only liveness and hard-deadline watchdog behavior. | `F3`, `F8`, `F15`, `F16`, `H4`. |
| `frontend/src/app/api/competitors/route.js:111-146` and `ads/route.js:88-123` | Return 500 on queue insert error; remove non-Vercel `exec()`; leave one Supabase queue path. | `F8`, `F10`. |
| `frontend/src/app/competitors/page.jsx:30-110` | Check `!res.ok` and JSON `error`; calculate top CTA counts from current ads rather than the static placeholder. | `F9`, `F10`. |
| `backend/worker/runner.py:108-192, run_daemon` | Retry result writes with bounded backoff and raise final failures. Immediately after claim set `active_job_id`, then wrap video lookup, file resolution/download, `process_job`, persistence, and completion in one owner-scoped `try/except/finally`. Except marks the exact owned running job failed and performs guarded cleanup; finally stops watchdog state and clears active ownership. Before claiming while idle, recover exact-current-worker orphans and stale waiting reclaims. `run_single()` raises after cleanup. Never overwrite valid `storage_path`. | `F12`, `H1`, `H2`. |
| `backend/worker/job_claim.py` | Add worker identity utilities and call migration 008 begin/adopt/finish RPCs for every reclaim. Zero rows means lost CAS and no cleanup. Include exact-current-worker idle orphans, stale `waiting/reclaim_cleanup` adoption, attempts handling, and artifact cleanup. Generate boot-aware IDs. Convert `/proc/<pid>/stat` start ticks using `/proc/stat` `btime` plus `SC_CLK_TCK`, compare in UTC with 60-second tolerance, and validate cmdline. Legacy IDs require cutoff; other hosts remain automatic untouched. | `H1`, `H2`, `H4`. |
| `backend/worker/recovery_cli.py` | Add `force-reclaim-host --hostname ... --dry-run|--apply --confirm-host ...`. Reject the current hostname and unsafe/malformed input, require service-role access, print IDs/statuses but no secrets, process old-host video rows through attempts/artifact cleanup, mark old-host running scraper rows `error`, and emit an audit summary. | Recover rows after EC2 replacement without weakening automatic host isolation; `H1`, `H8`. |
| `backend/worker/hard_deadline.py` | Add watchdogs for video and scraper workloads using the measured formulas; terminate the worker process after the applicable deadline so systemd restarts it and startup reclaim can run. | `H1`, `H4`, `F16`. |
| `backend/worker/orchestrator.py:55-156,363-429` | Keep stage progress as the only job heartbeat; delete per-attempt artifacts before retry; exclude `post_id=str(ctx.video_id)` and `post_type='analyzed_video'` from duplicate/novelty reads; preserve current storage path. | `H1`, `H2`, self-match mitigation. |
| `backend/competitors/ingest_competitor.py:292-334` | Accept/propagate `worker_id`, attach it to the batch and per-account running rows, emit progress/Healthchecks activity once per account, and expose full scraper timing so the scraper watchdog and grace formula are measurable. | `H4`, `F16`, `H8`. |
| `backend/intelligence/similarity.py:72-89` | Add a candidate/current-video exclusion parameter and exclude that ID from SHA-256 duplicate results. | Self-match mitigation. |
| `backend/preprocessor/extract_frames.py:16,43-50,103` | Cleanup helper must use the configured `FRAMES_DIR` and remove only exact `<video_id>` and `<video_id>_fps{N}` directories. | `H2`. |
| `frontend/src/app/api/analyze/route.js:14-32,82-110` | Keep the current new-analysis behavior; do not add a racy check-then-insert 409. Preserve explicit database errors for duplicate caller-supplied IDs. | Rerun safety is handled by self-exclusion and cleanup. |
| `frontend/src/app/analyzer/page.jsx:42-66`, `frontend/src/lib/analyzerStages.js`, `frontend/tests/analyzerStages.test.mjs` | Move stage mapping to a pure helper, import it in the page, and explicitly map `waiting` and `reclaim_cleanup` to index 0. Keep a defensive default. Test queued/waiting/reclaim states and assert requeued API data with `progressPct=0` cannot display stale prior progress. | UI parity for migration 008 reclaim transitions. |
| `frontend/src/middleware.js` | Add thin Edge-safe middleware; use pure auth logic from `frontend/src/lib/basicAuth.js`; exempt only exact `/api/health`. | `S4`, CVE-2025-29927 mitigation via Next upgrade. |
| `frontend/src/lib/basicAuth.js` | Export pure Basic Auth parsing, fail-closed decision, and constant-time comparison with no `next/server`, Node-only API, or alias import. | `S4`, testable under Node. |
| `frontend/src/lib/settingsKeyPolicy.js` | Export pure mask/filter functions for settings keys; ignore blank, whitespace, `*`, and `•` values. | `S2`, `S3`, testable under Node. |
| `frontend/src/app/api/settings/keys/route.js:84-180,223-315` | Use the pure key policy; remove hardcoded fallback; require admin env; never spread `process.env`; return masked values; accept only dirty, nonblank, nonmasked POST fields. | `S2`, `S3`. |
| `frontend/src/app/settings/page.jsx:145-340` | Keep masked placeholders in state without treating them as changed; submit only dirty fields and never send mask characters back as replacement secrets. | `S2`, `S3`. |
| `frontend/src/app/api/health/route.js` | Accept `simulate` only when `process.env.NODE_ENV === 'development'`. | `S9`. |
| `frontend/src/app/api/health/route.js`, `backend/worker/deploy_gate.py` | Expose `__system_worker_pause` as a degraded/paused deployment state without exposing secrets; clear it only after a successful restart and verification. | `H8`, operational safety. |
| `frontend/package.json`, `frontend/package-lock.json` | Raise `next` floor from `^14.2.5` [VERIFIED in code: `package.json:13`] to `^14.2.25`; change the test script to `node --test tests/*.test.mjs`; run `npm install`, `npm ls next`, `npm ci`, and `npm run build`. | `S8`, `F14`. |
| `backend/db/client.py:19-22` | Remove the silent anon-key fallback; fail closed unless `SUPABASE_SERVICE_ROLE_KEY` is present for the worker. Update tests/conftest to provide an explicit test client/key. | `S1`, `S2`, production safety. |
| `backend/intelligence/presenter.py:81-143` | Make matched-cluster updates and new Face++ registration idempotent; assign the change explicitly to this file, including a retry-safe lookup before registration. | Rerun side effects. |
| `frontend/src/app/api/competitors/ads/route.js:22` | Order ads by `last_seen_at DESC, captured_at DESC` after migration 010. | `F2`. |
| `backend/db/supabase_schema.sql` | Add final `last_seen_at`, `attempts`, scraper ownership/indexes, begin/adopt/finish reclaim RPCs, defaults, and bucket state. RPCs are `SECURITY DEFINER` with fixed search path, revoked from `PUBLIC`/`anon`/`authenticated`, and executable only by `service_role`. Explicitly replace broad grants around lines 629–636 with service-role-only grants. Keep migrations as the production path. | Fresh-install parity; `F2`, `F16`, `H1`, `S1`, `S7`. |
| `backend/db/generate_007_rollback.py` | Read production catalogs without mutation and generate a transactional, production-specific down script that restores exact pre-change RLS/force-RLS flags, ACLs/grant options, and owner-specific default ACLs for objects/roles touched by migration 007. Require an output path outside the worktree and add unit tests for mixed pre-existing RLS/grant states. | Exact `S1` rollback; avoid blanket disable/grant. |
| `backend/db/query_stats.py:74` | In the standalone lint-hygiene commit, replace the undefined `presenters` reference with `[]`. Do not add a new production query in this hardening release; the web dashboard already has its own presenter implementation. Add a mocked unit test proving `get_dashboard_metrics()` reaches its successful return without an `error` caused by `NameError`. | Fix the real `F821` and stop the CLI/helper from always returning zero/error metrics. |
| `backend/.env.example` | In the backend/SQL PR, define non-secret names for `HEALTHCHECKS_PROCESS_URL`, `HEALTHCHECKS_PROGRESS_URL`, initial floor values `WORKER_JOB_HARD_TIMEOUT_SEC=1800`, `WORKER_SCRAPER_HARD_TIMEOUT_SEC=3600`, `WORKER_RECLAIM_AFTER_SEC`, and backend admin/provider names; keep `!.env.example` in the root ignore policy. | `S3–S6`, `H1`, `H4`, backend fresh-install parity. |
| `frontend/.env.example`, tracked `frontend/.env.local` removal | In the frontend PR only, define non-secret `BASIC_AUTH_USER`, `BASIC_AUTH_PASSWORD`, `ADMIN_OVERRIDE_KEY`, and public/server Supabase variable names; untrack any `frontend/.env.local` without deleting the operator's local file. This intentional frontend-tree change occurs only after the Phase 4 Vercel environment gate. | Preserve the backend-first Vercel safety gate; `S3–S6`. |
| `.gitignore`, `.gitattributes` | Ignore `.env*` but re-include `.env.example`, repair heartbeat entry, add `*.sh text eol=lf`, normalize `backend/agents/prediction.py`, `backend/scrapers/tiktok/hashtag.py`, `backend/scrapers/tiktok/downloader.py`, and `backend/scrapers/scheduler.py` in a separate normalization commit, and set deploy executable bit with Git. | `S5`, `H8`. |
| `backend/worker/cosmetics-analyzer-worker.service` | Use `After/Wants=network-online.target`, `PrivateTmp=true`, `NoNewPrivileges=true`, `ProtectSystem=full`, provisional `MemoryMax=1536M` on the verified 2 GiB host, and no redundant `ReadWritePaths`; retain `KillMode=mixed` only after confirming the 30-second stop behavior is acceptable. Tightening is a later evidence-based change after large-file tests. | `H3`, `H11`, `H12`. |
| `deploy.sh` | For normal future deploys, fetch without touching live files, pause and recheck, drain both queues, stop the unit, verify inactive, then and only then fast-forward the live checkout to an explicit SHA, install the committed lock/unit, start, health-check, and unpause. Timeout leaves the flag set and never updates files. The first rollout follows the manual detached-worktree sequence because its old runner lacks pause support. Source external `backend/.env` without echoing values; never build frontend. Set executable bit from repo root with `git update-index --chmod=+x cosmetics-video-qc/deploy.sh`. | Prevent mixed old-process/new-files imports and `Restart=always` schema races; `H8`, `H3`. |
| `backend/worker/deploy_gate.py` | Add service-role commands to set/clear `settings.__system_worker_pause`; the runner must refuse new scraper pickup and video claims while paused, allowing the drain to reach zero without a new-claim race. On drain timeout, group running rows by worker hostname so a retired host is distinguishable from an active local job and direct the operator to the dry-run recovery CLI. | `H8`. |
| `backend/requirements.lock` | Generate on the EC2 Python 3.11 environment, not a developer machine, with `pip install -r backend/requirements.txt` followed by `pip freeze > backend/requirements.lock`; deploy with the committed lock and review heavy dependency changes. | `H8`, drift control. |
| `backend/requirements.txt`, `cosmetics-video-qc/ruff.toml` | Replace `ruff>=0.4.0` with exact `ruff==0.16.8`. Add Python 3.11 Ruff config selecting only `E4`, `E7`, `E9`, `F`, ignoring `E501`. Manually fix the known 26 findings in a separate commit; do not run broad `--fix`. | Stable, reviewable lint baseline; `F14`. |
| `<git-root>/.github/workflows/ci.yml` | Move the workflow to the actual repository root. Install dependencies without a later unpinned `pip install ruff`; assert `ruff --version` is `0.16.8`; run `ruff check --config cosmetics-video-qc/ruff.toml cosmetics-video-qc/backend`; run the integration-excluded pytest command; add Node 22 `npm ci`, tests, and build under the frontend directory. Require green reruns before merge. | `F14`, deterministic CI and path correctness. |
| `backend/tests/test_phase13_ads_and_youtube.py:244-269` | Mock `.upsert()` and assert `on_conflict='platform,ad_archive_id'`; assert `id` and `captured_at` are absent. | `F1`, `F2`, `F14`. |
| `backend/tests/test_ads_dedup_and_fingerprint.py` | Add text-only, expiring creative URL, `None` text, all-empty, in-batch, and NULL-policy tests. Add real sanitized dry-run URL shapes: two Meta snapshot URLs with the same path and different `id` values must differ; tracking/signature changes with the same identifying ID must remain stable; a generic snapshot URL without an identity parameter must be omitted. | `F4–F6`, `F14`. |
| `backend/tests/test_worker_reclaim_and_cleanup.py` | Add failures at lookup/resolve/process/save/complete boundaries; exact-current-worker idle orphan recovery; attempts 0→1 and cap; two-caller CAS race with one winner; waiting state non-claimability and stale adoption; five-table/disk cleanup; self-exclusion; original-file guard; `_fps` cleanup; and process-start conversion/tolerance tests. | `F12`, `H1`, `H2`, `F14`. |
| `frontend/tests/basicAuth.test.mjs`, `frontend/tests/settingsKeyPolicy.test.mjs` | Import pure libraries under `node --test`; test 401, exact health path, spoofed header input, missing credentials, masking, dirty filtering, and no env leakage. Use `next start` for the actual middleware wiring. | `S2–S4`, `F14`. |
| `backend/tests/test_worker_reclaim_and_cleanup.py`, `backend/tests/test_scraper_reaper.py`, `backend/tests/test_deploy_gate.py`, `backend/tests/test_recovery_cli.py` | Add F16 stale-row reaper, F15 totals, progress-only heartbeat/hard-deadline behavior, old-boot/recycled-PID recovery, current worker protection, live unrelated-PID recovery, cutoff-gated legacy recovery, other-host automatic non-reclaim, guarded retired-host dry-run/apply, queued/batch/per-account scraper ownership, and pause/drain race tests. | `F15`, `F16`, `H1`, `H4`, `H8`, `F14`. |
| `backend/tests/test_audit_fixes.py::test_supabase_schema_contains_all_fixes` | Assert scraper ownership, attempts, all three reclaim RPC definitions, fixed search paths, explicit service-role execute grants, and service-role-only schema defaults; fail on table/function/sequence grants to `anon`, `authenticated`, or `PUBLIC`. | Prevent fresh installs from losing CAS recovery or restoring insecure grants; `S1`, `H1`, `F14`. |
| `backend/tests/test_supabase_integration.py`, `backend/tests/conftest.py`, `backend/pytest.ini` | Register `supabase_integration`; module-skip before importing `db.client` unless explicit CLI opt-in is present; require dedicated disposable-project integration variables; refuse the production URL/ref and any fallback to normal `.env`; add cleanup/finalizers for every claimed/seeded fixture. Standard runs still explicitly ignore this file. | Prevent CI failure and production claims/writes; `F14`. |
| `backend/tests/test_query_stats.py` | Mock the database chain used by `get_dashboard_metrics()` and assert the successful response has `presenters == []`, expected metric keys, and no `error`; this stays in the normal isolated suite. | Keep the one-line `query_stats.py` fix covered despite quarantining the old integration module. |

## 6. Secret rotation procedure

Rotate every value found in `backend/.env`, `frontend/.env.local`, Vercel, EC2, and Supabase settings. The archive is treated as compromised because it contains live values [UNVERIFIED — check on prod: inspect the secret manager and `.env` files without printing values]. Checklist:

1. Inventory names only:

   `GEMINI_API_KEY_1..5`, `GROQ_API_KEY_1..5`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `ACRCLOUD_ACCESS_KEY`, `ACRCLOUD_ACCESS_SECRET`, `RAPIDAPI_KEY`, `FACEPP_API_KEY`, `FACEPP_API_SECRET`, `YOUTUBE_API_KEY`, all 12 Apify token slots, `ADMIN_OVERRIDE_KEY`, `BASIC_AUTH_USER`, and `BASIC_AUTH_PASSWORD`.

   Also inventory secret-file paths in history without printing contents: `git log --all --name-only --pretty=format: -- '**/.env' '**/.env.*' | sort -u`. Confirm in GitHub repository settings that the repository is private and review current collaborators/deploy keys. Treat every value ever committed as exposed regardless of current privacy.

2. Query the names present in `settings.__system_api_keys` without selecting values into logs:

   ```sql
   SELECT jsonb_object_keys(value) AS configured_key_name
   FROM public.settings
   WHERE key = '__system_api_keys';
   ```

   Include every Gemini and Groq key name found there, not just the 12 Apify slots. `backend/config/api_keys.py:40-56,104-113` merges the settings row over environment values, so an old row value can keep a revoked provider key live.
3. Confirm whether Supabase uses legacy JWT keys or the newer publishable/secret key format before changing either value. `[UNVERIFIED — check on prod: Supabase Dashboard → Project Settings → API; record key type, never the value.]`
4. Generate new `ADMIN_OVERRIDE_KEY`, Basic Auth credentials, provider credentials, and replacement Supabase keys in the approved secret manager.
5. For legacy JWT keys, pre-stage the replacement values and exact Vercel/EC2 update commands, then use a maintenance window: pause traffic and the worker, rotate the JWT secret in Supabase, immediately update Vercel Production/Preview `NEXT_PUBLIC_SUPABASE_ANON_KEY` and server-side service-role values, trigger a new Vercel deploy because the anon key is bundled into the frontend build, update EC2 `backend/.env`, restart the worker, verify both, and resume. Rotating the legacy JWT secret invalidates the old anon/service-role pair immediately, so overlap and "verify before revoking" are impossible; accept and communicate the brief outage. Do not run Vercel and EC2 with mismatched legacy key pairs.
6. For new-format Supabase keys, add the new publishable/secret values to Vercel and EC2 first, deploy/restart, verify the new values are active, then revoke the old values. Keep the anon/public value out of server-only secret fields and keep the secret value out of `NEXT_PUBLIC_*` fields.
7. Replace or clear every stale Gemini/Groq/Apify/provider value in `settings.__system_api_keys`; verify masked GET output and force the worker to reload the new pool.
8. Update Vercel Basic Auth/admin values and EC2 `backend/.env` atomically: write a mode-600 temporary file, validate required names, rename it, and restart the worker only after the service-role role check passes. Keep the pre-change backup outside the Git worktree.
9. Encrypt the pre-rotation `pg_dump` with the approved key, copy it off EC2, verify decryption/restore access, and delete the unencrypted local dump after the retention policy permits.
10. Revoke/delete every old provider key, Supabase key, admin key, and Basic Auth credential. Remove live values from the current tree, Vercel Preview/Production, active EC2 files, Supabase settings, and CI artifacts; verify replacements work. Revocation is what makes copies in existing Git history harmless—do not claim rotation removed history. Record the private-repository/access review. If organizational policy requires history removal, schedule a separate coordinated `git filter-repo` rewrite after rotation, including all refs/tags, force-push approval, collaborator notification, cache/artifact cleanup, and fresh clones; rewriting history never reverses prior exposure and is not a substitute for revocation.
11. Run one capability test per provider and record only status, timestamp, and non-secret identifier suffixes.

## 7. Test plan

### Backend

Committed `ruff.toml`:

```toml
target-version = "py311"

[lint]
select = ["E4", "E7", "E9", "F"]
ignore = ["E501"]
```

```bash
cd <project-root>
python -m pytest backend/tests/ -v --maxfail=1 \
  --ignore=backend/tests/test_supabase_integration.py \
  -m "not supabase_integration"
test "$(ruff --version)" = "ruff 0.16.8"
ruff check --config ruff.toml backend/
```

Never run `test_supabase_integration.py` on EC2 or against the production Supabase project. It may run only against a disposable project with the explicit CLI flag and dedicated integration environment variables after its claim/seed cleanup is implemented.

Required assertions:

- `test_phase13_ads_and_youtube.py::test_ingest_competitor_ads_db`: `.upsert`, conflict target, no `id`, no `captured_at`.
- `test_ads_dedup_and_fingerprint.py`: text-only stable ID; expiring creative-query stability; sanitized real Meta snapshot shapes preserve differing `id`/`ad_id` identities while dropping tracking parameters; generic non-identifying snapshot URLs are omitted; `None` text with identifying URL; all-empty returns `None`; in-batch dedup; NULL rows skipped/logged.
- `test_worker_reclaim_and_cleanup.py`: lookup/resolve/process/save/complete exceptions all fail and clean the owned job; idle sweep recovers exact-current-worker orphans; two begin-reclaim callers yield one CAS winner and one zero-row loser with no loser cleanup; `waiting` is non-claimable and stale waiting is adopted; begin and finish reset progress to 0; attempts/cap behavior; old-boot/recycled PID; process start conversion using `btime + ticks/CLK_TCK` with 60-second tolerance; real worker protection; unrelated process recovery; other-host isolation; all DB/disk cleanup paths; original upload/storage path survive.
- `test_scraper_reaper.py`: queued pickup stores the boot-aware `worker_id`; `ingest_all_active_competitors` receives it; batch and per-account rows store it; old-boot/dead owners become errors; real live worker rows stay running; recycled/unrelated PID owners are recoverable; other-host rows stay automatic untouched; stale thresholds and terminal-row guards hold; progress is emitted once per account; `F15` totals posts plus ads; the scraper watchdog terminates a hung run.
- `test_recovery_cli.py`: current hostname is rejected; dry-run is non-mutating and lists only the named old host; apply requires exact host confirmation, advances video attempts with disk cleanup, marks old-host scraper rows error, leaves every other host untouched, and emits an audit summary.
- `test_generate_007_rollback.py`: mixed pre-existing enabled/disabled/forced RLS states, policies, grants, grant options, and owner-specific default ACLs generate an exact transactional inverse with no blanket anon grant.
- `test_query_stats.py`: mocked successful dashboard metrics return `presenters == []` and no error, covering the former undefined variable without touching Supabase.
- `test_deploy_gate.py`: pausing prevents a new claim while a current job drains; timeout leaves the worker paused rather than racing a restart.
- `test_audit_fixes.py::test_supabase_schema_contains_all_fixes`: canonical schema includes the new columns/indexes and contains no grants or default grants to `anon`, `authenticated`, or `PUBLIC`; `service_role` retains required access.
- Add a test for self-exclusion in both SHA-256 duplicate and novelty reads.

### Frontend

Current `npm test` runs only `tests/whatIfEngine.test.mjs` [VERIFIED in code: `frontend/package.json:9-10`]. Extend the command or add explicit commands. Run pure logic tests without importing `next/server` or the `@/` alias:

```bash
cd <project-root>/frontend
npm ci
npm test
npm run build
node --test tests/basicAuth.test.mjs tests/settingsKeyPolicy.test.mjs
npm ls next
```

Middleware wiring is tested only after the production bundle starts. Add one integration check after `npm run build`:

```bash
npm run start -- -p 3100
curl -i http://127.0.0.1:3100/
curl -i http://127.0.0.1:3100/api/health
curl -i http://127.0.0.1:3100/api/health-anything
curl -i -H 'x-middleware-subrequest: middleware:middleware:middleware' http://127.0.0.1:3100/
```

Expected: unauthenticated page is 401 or 503 when credentials are absent, exact `/api/health` is exempt, `/api/health-anything` is protected, and the spoofed header does not bypass authentication.

`frontend/tests/analyzerStages.test.mjs` must also prove `queued`, `waiting`, and `reclaim_cleanup` map to index 0 and that a requeued payload uses 0% progress.

### CI

The hosting log establishes `Cosmetics_Media_Team` as the repository root. Move the workflow to `<git-root>/.github/workflows/ci.yml` in the backend/SQL PR and use the nested project paths below. The current nested workflow has never been run by GitHub, so treat that PR's first run as informational only while triaging it; require a green rerun before merging the backend/SQL PR. Run the same required workflow again on the later frontend PR. Phase 6 verifies those results; it does not introduce CI.

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: '22'
    cache: npm
    cache-dependency-path: cosmetics-video-qc/frontend/package-lock.json
- run: npm ci
  working-directory: cosmetics-video-qc/frontend
- run: npm test
  working-directory: cosmetics-video-qc/frontend
- run: npm run build
  working-directory: cosmetics-video-qc/frontend
```

Rewrite the backend job paths to `cosmetics-video-qc/backend/requirements.txt`, `PYTHONPATH=cosmetics-video-qc/backend`, and `pytest cosmetics-video-qc/backend/tests/ --ignore=cosmetics-video-qc/backend/tests/test_supabase_integration.py -m "not supabase_integration"`. Do not expose Supabase production secrets to CI. First-run triage must confirm the integration module was excluded, not add production credentials. Remove the workflow's unpinned `pip install ... ruff`; install the exact requirement, assert `ruff --version` equals `ruff 0.16.8`, and run `ruff check --config cosmetics-video-qc/ruff.toml cosmetics-video-qc/backend`. The hygiene commit must reduce the selected baseline from the known 26 findings to zero. Stricter rule families are explicitly outside this PR.

## 8. Production verification (no staging exists)

For the reclaim test, use a dedicated generated video/job pair and delete it after the assertion; never reuse a real upload:

```bash
VIDEO_ID=$(uuidgen)
JOB_ID=$(uuidgen)
HOSTNAME_FULL=$(python3 -c 'import socket; print(socket.gethostname())')
CURRENT_BOOT_ID=$(tr -d '-' </proc/sys/kernel/random/boot_id)
OLD_BOOT_ID=$(python3 -c 'import sys; s=sys.argv[1]; print(("0" if s[0] != "0" else "1") + s[1:])' "$CURRENT_BOOT_ID")
DEAD_PID=$(python3 - <<'PY'
from pathlib import Path

pid_max = int(Path('/proc/sys/kernel/pid_max').read_text().strip())
for pid in range(pid_max, 1, -1):
    if not Path(f'/proc/{pid}').exists():
        print(pid)
        break
else:
    raise SystemExit('no unused PID available for reclaim fixture')
PY
)
CURRENT_BOOT_DEAD_WORKER_ID="${HOSTNAME_FULL}-${CURRENT_BOOT_ID}-${DEAD_PID}-00000000-0000-0000-0000-000000000000"
OLD_BOOT_RECYCLED_WORKER_ID="${HOSTNAME_FULL}-${OLD_BOOT_ID}-$$-00000000-0000-0000-0000-000000000001"
LIVE_UNRELATED_WORKER_ID="${HOSTNAME_FULL}-${CURRENT_BOOT_ID}-$$-00000000-0000-0000-0000-000000000002"
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
  -v video_id="$VIDEO_ID" -v job_id="$JOB_ID" -v worker_id="$CURRENT_BOOT_DEAD_WORKER_ID" <<'SQL'
INSERT INTO public.videos (id, filename, file_path, storage_path)
VALUES (:'video_id'::uuid, 'reclaim-test.mp4', 'reclaim-test.mp4', 'uploads/reclaim-test.mp4');
INSERT INTO public.analysis_jobs
  (id, video_id, target_platforms, status, current_stage, progress_pct,
   worker_id, heartbeat_at, started_at)
VALUES
  (:'job_id'::uuid, :'video_id'::uuid, '["all"]'::jsonb, 'running',
   'test', 5, :'worker_id', now() - interval '2 hours',
   now() - interval '2 hours');
SQL
```

Use separate generated video/job UUID pairs with the same insert template for `OLD_BOOT_RECYCLED_WORKER_ID` and `LIVE_UNRELATED_WORKER_ID`; record every fixture ID for cleanup. The shell PID is deliberately alive but its command line is not the configured worker entrypoint.

After the reclaim assertions, remove the fixture and verify its dependent rows are gone:

```bash
psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 \
  -v video_id="$VIDEO_ID" -v job_id="$JOB_ID" <<'SQL'
DELETE FROM public.analysis_jobs WHERE id = :'job_id'::uuid;
DELETE FROM public.videos WHERE id = :'video_id'::uuid;
SELECT count(*) FROM public.findings WHERE job_id = :'job_id'::uuid;
SELECT count(*) FROM public.reports WHERE job_id = :'job_id'::uuid;
SELECT count(*) FROM public.content_features WHERE post_id = :'video_id' AND post_type = 'analyzed_video';
SELECT count(*) FROM public.content_embeddings WHERE post_id = :'video_id' AND post_type = 'analyzed_video';
SQL
```

| Step | Exact command or action | Expected result |
|---|---|---|
| 0. Hosting baseline | On EC2: `sudo systemctl is-active cosmetics-analyzer-worker`; in Vercel: inspect the current deployment Root Directory; in Git: `git rev-parse --show-toplevel` | Worker is active; Vercel points at `cosmetics-video-qc/frontend` for the nested repository; all follow-up paths match the discovered Git root. |
| 1. Health | `curl --fail-with-body -sS https://<production-host>/api/health` | HTTP 200; no simulated failure in production. |
| 2. Basic Auth | `curl -i https://<production-host>/` without credentials | 401; no page body. |
| 3. Health exemption | `curl -i https://<production-host>/api/health` without credentials | 200 health response. |
| 4. Spoofed header | `curl -i -H 'x-middleware-subrequest: middleware:middleware:middleware' https://<production-host>/` | Still 401. |
| 5. Anonymous DB denial | With anon key only: `curl -i "$SUPABASE_URL/rest/v1/videos?select=id" -H "apikey: $SUPABASE_ANON_KEY"` | Permission denied, not an empty successful result. |
| 6. Anonymous RPC denial | With anon key only: `curl -i "$SUPABASE_URL/rest/v1/rpc/claim_next_processing_job" -H "apikey: $SUPABASE_ANON_KEY" -H 'Content-Type: application/json' --data '{"p_worker_id":"anon-test"}'` | Permission denied. |
| 7. Service-role access | Run the same health/table checks with service-role credentials without printing them | Worker and server routes can read/write required tables. |
| 8. Signed upload | Use Analyzer UI for a valid video through `uploadToSignedUrl` | Upload completes after RLS; job queues. |
| 9. Small upload | Analyzer UI, valid `<4 MB` video | All stages complete; report and findings render. |
| 10. Large upload | Analyzer UI, valid `>4 MB` video; capture cgroup `memory.current`, `memory.peak`, swap, and OOM counters | Signed URL upload and worker processing complete under provisional `MemoryMax=1536M`; no cgroup OOM. |
| 11. 50 MB limit | Analyzer UI, valid `>50 MB` video; capture the same memory evidence | Either completes or shows a graceful documented application limit; no orphaned running job or cgroup OOM. Do not tighten memory from this single run. |
| 12. Ads dedup preview | Run the Phase 2 duplicate preview before migration 009 and compare its result with the delete count | Only rows sharing `(platform, ad_archive_id)` are candidates; oldest `captured_at`, then oldest UUID `id`, is retained. |
| 13. Ads stability | Trigger the same competitor scrape twice; then query `competitor_ads` grouped by `(platform, ad_archive_id)` and order the API response | No duplicate fingerprintable rows; NULL skipped count is logged; API orders by `last_seen_at DESC, captured_at DESC`. |
| 14. CTA/error UI | Force a 401/500 response from competitor APIs in browser DevTools | UI shows failure/stale banner after three failures; no false success. |
| 15. Disk cleanup | Inspect downloads/`FRAMES_DIR` after one completion, one caught failure, one requeue, one attempts-cap failure, and one watchdog-kill/startup-reclaim cycle | Every generated download/frame artifact is removed on each path; the original `data/uploads` file and unrelated video directories remain. |
| 16. Reclaim | Create dedicated fixtures using exact hostname and boot-aware IDs: current-boot/dead PID, old-boot ID using a currently live recycled PID, current-boot/live unrelated shell PID, real worker PID, and other-host owner. Seed DB/disk artifacts and nonzero progress. Exercise startup, cutoff-aged idle sweep, and retired-host CLI dry-run/apply; delete every fixture. | Dead/old-boot owners recover; unrelated PID is not mistaken for the worker; real worker stays untouched; other-host rows change only through confirmed operator apply; retry/cap/startup paths clean generated artifacts, preserve uploads, and reset requeued progress to queued/0% in DB and UI. |
| 17. Deploy pause/drain | Run `python -m worker.deploy_gate pause`; wait at least one 3-second poll interval; verify no new video claim or scraper pickup; drain both `analysis_jobs.status='running'` and `scraper_runs.status='running'`; restart; run `python -m worker.deploy_gate resume` only after health passes | No new claim occurs after pause; timeout leaves the system paused and `/api/health` reports degraded/paused; a restart cannot kill an active job. |
| 18. Worker restart | `sudo systemctl restart cosmetics-analyzer-worker && sudo systemctl is-active cosmetics-analyzer-worker` | Active; heartbeat updates; no duplicate scraper execution. |
| 19. Dead-man/watchdog | Run a controlled hard-deadline test and observe both Healthchecks checks | Process check alerts on worker termination; progress check alerts when progress stops; next worker startup reclaims the stale job. |
| 20. Reboot | Record `/proc/sys/kernel/random/boot_id`; run `test -f /var/run/reboot-required && echo reboot-required || echo no-reboot-required`; then `sudo shutdown -r now` during the approved quiet window if required; record the new boot ID | EC2 returns with a changed boot ID; systemd starts the worker with the new boot-aware identity; old-boot fixtures recover even if a PID is reused; `/api/health` passes and one queued test job completes. |
| 21. Basic settings auth | Request `/api/settings/keys` without admin header, then with the rotated header | 401/403 without it; masked values only with it; no `process.env` dump; settings row stale Gemini/Groq keys are cleared/replaced. |
| 22. Git hygiene | `git ls-files | grep -iE '(^|/)\.env(\.|$)' || true` and `git diff --check` | No tracked env files except explicitly allowed examples; no whitespace errors; `.gitattributes` normalizes line endings. |

## 9. Rollback procedures

### RLS rollback

Only after confirming the failure is caused by migration 007, run the reviewed/checksummed production-specific `migration_007.down.sql` generated before Phase 1. Then rerun the Phase 0 catalog exports and diff them against `relations-security.csv`, `schema-acl.csv`, `function-acls.csv`, `default-acls.csv`, and `policies.csv`; every touched ACL and RLS flag must match. Never replace this with blanket `DISABLE ROW LEVEL SECURITY` or broad anon grants. If the artifact/checksum is missing or the diff fails, stop and restore from the verified database backup.

### Ads dedup rollback

> **SUPERSEDED — DO NOT EXECUTE THIS ROLLBACK.** Use the immutable full-backup and
> restore procedure produced and tested under C1.2 for the selected 009/013 branch.

If migration 010 is already installed, roll it back first. Take a fresh post-migration database backup before restoring the pre-backfill copy; the following operation is intentionally destructive to post-backup ads:

```sql
ALTER TABLE public.competitor_ads
  DROP CONSTRAINT IF EXISTS uq_competitor_ads_platform_archive;
TRUNCATE TABLE public.competitor_ads;
INSERT INTO public.competitor_ads (
  id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format,
  cta_text, publisher_platforms, is_active, start_date, end_date,
  reach_estimate, spend_range, budget_tier, country_captured, creative_urls,
  ad_detail_url, captured_at
)
SELECT
  id, competitor_name, platform, ad_archive_id, source, ad_text, ad_format,
  cta_text, publisher_platforms, is_active, start_date, end_date,
  reach_estimate, spend_range, budget_tier, country_captured, creative_urls,
  ad_detail_url, captured_at
FROM public.competitor_ads_bak;
```

Do not use a DELETE based on a newly computed SQL hash. The backup table is the recovery source, and the down operation drops all rows scraped after the backup by design.

### Code rollback after migration 009

> **SUPERSEDED — DO NOT EXECUTE AS WRITTEN.** Use the schema-compatibility and exact-SHA
> rollback procedure approved for Release A under sections G and H.

Prefer rolling forward with a corrected backend. A pre-release backend uses plain `.insert()` for ads and is incompatible with `uq_competitor_ads_platform_archive`. If emergency rollback to that code is unavoidable, stop the worker first and drop only the unique constraint before starting the old revision:

```sql
ALTER TABLE public.competitor_ads
  DROP CONSTRAINT IF EXISTS uq_competitor_ads_platform_archive;
```

This preserves rows but temporarily permits duplicates. Record the integrity regression, do not run the destructive backup restore unless data rollback is separately required, and reapply migration 009 before returning to the new upsert code.

### Attempts / worker rollback

```sql
DROP FUNCTION IF EXISTS public.finish_reclaim_processing_job(UUID, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.adopt_waiting_reclaim(UUID, TEXT, INTEGER, TEXT);
DROP FUNCTION IF EXISTS public.begin_reclaim_processing_job(UUID, TEXT, INTEGER, TEXT);
DROP INDEX IF EXISTS public.idx_analysis_jobs_reclaim;
ALTER TABLE public.analysis_jobs DROP CONSTRAINT IF EXISTS analysis_jobs_attempts_check;
ALTER TABLE public.analysis_jobs DROP COLUMN IF EXISTS attempts;
DROP INDEX IF EXISTS public.idx_scraper_runs_worker_recovery;
ALTER TABLE public.scraper_runs DROP COLUMN IF EXISTS worker_id;
```

Restore the previous code/unit revision from a known operator-selected commit only after applying the compatibility step above when that revision still uses ad `.insert()`:

```bash
git reset --hard <pre-deploy-commit-sha>
sudo cp backend/worker/cosmetics-analyzer-worker.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart cosmetics-analyzer-worker
```

Use `git reset --hard` only with the explicitly selected pre-deploy SHA and only after preserving the database dump and current worktree evidence.

### Frontend rollback

Use Vercel Instant Rollback to restore the previous deployment. Reapply Basic Auth and secret settings before reopening traffic.

### Not reversible

Secret revocation/rotation is not reversible. Do not restore old provider keys, Supabase keys, admin keys, or Basic Auth credentials from the archive. Reissue a new credential if a rotated value fails.

## 10. Open questions answeared for the operator

1. Production hostname — confirmed
mediateam-three.vercel.app (from Vercel → media_team project → Domains). Use this — not the auto-generated deployment URL, which changes every deploy — for Healthchecks, Basic Auth testing, and the production verification table. EC2 only runs the background worker; it has no web server of its own.

2. Supabase connection string and restore test — confirmed

Connection string (Session pooler):
  postgresql://postgres.mplkskjsjubhfsraukmo:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres

Port 5432, IPv4-reachable, matches your EC2 region (ap-south-1). Store as a secret in backend/.env; [YOUR-PASSWORD] is your Postgres user password, not the anon/service-role key.

Restore test: required — you're on Supabase's free tier, so there's no automated backup on their side; the Phase 0 dump is your only recovery path. Process:
Take the pg_dump as part of Phase 0; it stays on EC2 as the actual rollback artifact.
scp a copy down to your PC (original untouched on EC2).
Restore the copy into a local Docker/pgvector container, verify with row counts on key tables.
Delete the local copy once confirmed. The EC2 original remains, governed by the retention window in question 5.

3. Durations (reels vs. long-form video)
No exact numbers needed now — start with safe floors (1800s per video job, 3600s per scrape), tighten after real runs. Treat reels up to 4 minutes as the release target. Add one 20-minute test file to production checks as informational; if it fails, document long-form as unsupported for now (watch for Supabase's 50MB upload cap, t3.small memory under long frame extraction, and whether 1800s is enough).

4. Unused buckets (frames, reports, exports)
Deferred — decide after testing. Make them private now (migration 011, reversible, no code uses them). Leave delete-vs-keep until you've confirmed in Supabase Storage that they're empty and nothing will use them.

5. Retention

competitor_ads_bak: keep until two clean scrapes and ~14 days pass, then drop.
.env backup from EC2: delete within ~72 hours of new keys being verified.
Encrypted database dump: keep on EC2 ~30 days (or until confident post-release), then delete.

6. Alerts (Healthchecks)
Healthchecks.io free tier. Two checks:

Worker process: 1 min period, 2 min grace.
Worker progress: 5 min period, 15 min grace.
Store ping URLs in backend/.env as HEALTHCHECKS_PROCESS_URL / HEALTHCHECKS_PROGRESS_URL. Recipients are your call.

7. Queue SLO
Revisit scaling if the oldest queued job waits over 20 minutes twice in a week, or EC2 CPU credits (CloudWatch) stay low. Otherwise keep H6/H7 deferred, as the plan already does.

8. Vercel and EC2 deploys

Vercel: merging to production branch deploys immediately — frontend PR stays unmerged until Phase 4, after Basic Auth vars are set. Set those vars for Preview too, since PR branches get preview deployments. Confirm production branch under Settings → Git.
EC2 via Tabby: not a plain git pull — Phase 0 and the release gate use a fetch, a separate release folder, stopping the worker, then fast-forward to an exact commit; deploy.sh handles this.

9. Git history
No history rewrite. GitHub repo is confirmed private; your org doesn't require a rewrite regardless. After Phase 5's key rotation, old keys in history are dead.

10. Disposable Supabase project
Skipped — no need to provision one. Rely on mocked tests for the integration suite; do full validation during your real testing pass, and clear test data before production instead of a separate rehearsal project.
