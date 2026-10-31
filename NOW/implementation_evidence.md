# Production hardening implementation evidence

## Local baseline

- Date: 2026-09-28 (Asia/Colombo)
- Baseline commit: `ef0b08d4e0aeed2c9f750f907f28c79deaeea322`
- Local runtime observed: Python 3.13.9, Node 22.14.0, npm 11.19.0
- Supported release runtime remains Linux/Python 3.11 and must be verified separately.
- The pre-existing modification to `NOW/implementation_plan.md` was preserved.

## Local verification record

- Backend: `python -m pytest backend/tests -m "not supabase_integration" --ignore=backend/tests/test_supabase_integration.py -p no:cacheprovider -q` — 103 passed, 1 disposable-PostgreSQL test skipped locally, 3 dependency warnings.
- Frontend: `npm test` — 18 passed.
- Frontend production build: `npm run build` — passed.
- Built-server middleware/health integration: `npm run test:integration` — passed.
- Python static checks: `ruff check --config ruff.toml backend scripts` — passed.
- Python compile smoke: every tracked/local Python source under `backend` and `scripts` passed `python -m py_compile`.
- Frontend production dependency audit: `npm audit --omit=dev` — zero vulnerabilities.
- Patch whitespace validation: `git diff --check` — passed.

## Required evidence not yet available

- Production read-only migration/schema report from `backend/db/preflight_release_readonly.sql`.
- Credential rotation and revocation evidence.
- Linux/Python 3.11 reproducible lock generation and clean install.
- Disposable PostgreSQL migration/RLS catalog tests.
- Linux shellcheck and `systemd-analyze verify` results.
- GitHub required-check/branch-protection evidence.
- EC2/Vercel hosted acceptance evidence.
- Release B Google SDK migration evidence.

No production database mutation, secret rotation, push, deployment, or service restart was performed while collecting this evidence.
