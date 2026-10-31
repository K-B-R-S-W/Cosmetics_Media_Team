# Production deployment runbook

Do not deploy until local lint, unit tests, and the frontend production build pass.
Database migrations are applied manually, in numeric order, after generating and
reviewing the migration 007 rollback snapshot. First run
`backend/db/preflight_release_readonly.sql` in production and select the migration
branch from its evidence. Do not edit migration 009 if it is applied or uncertain.
Run `backfill_ad_ids.py` without flags for its dry-run report; an approved apply
requires `--apply --fingerprint-version 2` and must report no unresolved collision.

Apply `backend/db/migration_017_release_a_followup_hardening.sql` and rerun the
read-only preflight before deploying this application revision. The worker and
admin API routes depend on the presenter-completion, atomic ad-backfill, and
admin-attempt RPCs introduced by that migration. Do not deploy the application
first: missing RPCs intentionally fail these production paths closed.

Application revisions containing the analyzer Stop button additionally require
`backend/db/migration_018_analysis_job_cancellation.sql` before the frontend or
worker is deployed. Verify `cancel_analysis_job(uuid)` with the read-only
preflight after applying it.

For the first rollout, create a clean worktree from the exact reviewed commit:

```bash
git fetch --prune origin
git worktree add ../cosmetics-video-qc-release <40-character-commit-sha>
cd ../cosmetics-video-qc-release/cosmetics-video-qc
./deploy.sh <40-character-commit-sha>
```

`deploy.sh` refuses dirty trees, enables the database pause gate, drains active
analysis work, stops the worker, checks out the exact SHA, installs locked
dependencies, verifies/installs the systemd unit, restarts the worker, checks
`HEALTH_URL` for a fresh paused-online worker, resumes claims, and then requires a
second fully-ready health result. Any failure re-establishes the pause gate. Vercel owns the frontend deployment;
the EC2 script never builds it. If the script exits before resume, leave the gate paused while investigating;
resume explicitly with `cd backend && ../venv/bin/python -m worker.deploy_gate resume`.

`backend/requirements.lock` was generated and verified on Ubuntu 24.04 with
Python 3.11. The deploy script and CI require its machine-readable provenance
header and reject commits that are not reachable from `DEPLOY_APPROVED_REF`
(default: `origin/main`). Regenerate and re-verify the lock in the same production
environment whenever direct dependencies change.

The Supabase integration test is intentionally excluded from normal runs. It may
only run against a disposable project with `--run-supabase-integration`, dedicated
`SUPABASE_INTEGRATION_URL` and `SUPABASE_INTEGRATION_SERVICE_ROLE_KEY` values,
`SUPABASE_INTEGRATION_EXPECTED_PROJECT_REF`, and explicit production
`SUPABASE_URL`/`SUPABASE_PRODUCTION_PROJECT_REF` values. Both canonical project
references are validated and must differ before collection proceeds.
