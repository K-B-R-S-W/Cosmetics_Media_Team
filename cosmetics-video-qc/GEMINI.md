# Project rules (whole app)

These rules are binding for every change in this repository. They supplement the
step instructions in the active checkpoint and never override them.

Part A applies to every area (Trends, Settings, Dashboard, Analyzer, Competitor
Intel, Product Intel, backend, worker). Part B applies to Product Intel only.

---

# PART A - GENERAL RULES (every area)

## A1. Before you change anything

- List the files to add or change and what changes in each, then proceed.
- Fix only bugs inside the area you were asked to work on. Report anything else;
  do not silently fix it.
- Do not rewrite a working system without a clear technical reason.

## A2. UI testing rule (scoped to the area you touched)

Every UI change must be tested like this:

1. **Run Playwright with trace, screenshot and video recording on** for every
   test (`trace: "on"`, `screenshot: "on"`, `video: "on"`), using
   `playwright.claude.config.mjs`.
2. **Scope: run Playwright only for the UI areas you touched** (for example, only
   the Trends specs when you changed Trends). Do **not** run the whole e2e suite
   unless the owner explicitly says "run full". When you do run only an area,
   say which specs you ran and which you did not.
3. **A shared fixture fails the test, or logs a finding,** on:
   - console errors and warnings,
   - uncaught page errors,
   - failed requests,
   - any HTTP 4xx or 5xx response,
   - hydration errors,
   - broken images.
4. **Viewports and states:** test at **1440, 820 and 390 px**, for every tab,
   dialog, empty, loading and error state of the touched area.
   - The default e2e suite (`playwright.config.mjs`) starts its own dev server on
     a free port against a **fake Supabase** (`e2e/support/fakeSupabase.mjs`) and
     must never read live storage. Do not start a separate dev server; reuse what
     the config starts.
   - A **real-data pass** (the production-backed local app) is a separate,
     **read-only** browsing pass and only runs when the owner approves it. It must
     not click anything that writes or spends: no Find New Reels, scan, shortlist,
     cancel, save, retry, rematch or settings change.
5. **Open the screenshots and traces yourself** and review layout, overflow,
   clipped text, wrong numbers and unreadable states. Green tests alone are not
   enough. Describe what you saw.
6. **List every finding** with severity, evidence (screenshot or trace path) and
   a proposed fix.
7. **No silent blanks.** Every lazy or expandable area (expanded rows, dialogs,
   drawers, tabs) must end in exactly one of: data, an explicit empty message, or
   an error with a retry. A test must expand the first 30 rows of every table on
   real data and fail if any expanded area is blank or still shows a loading text
   after 10 seconds.

### Playwright UI mode (real-time view)

`npx playwright test --ui` opens an interactive desktop window. An agent cannot
see or operate it, so the agent must **not** claim it ran UI mode. Instead:

- The agent runs the specs (headless, or `--headed` if it is on the owner's own
  desktop session) with trace, screenshot and video on, opens the results, and
  reports what it saw.
- The agent then gives the owner the exact commands to watch it live:
  - `npx playwright test <spec files> --ui --config playwright.claude.config.mjs`
  - to serve UI mode to a browser tab on a machine without a display:
    `npx playwright test <spec files> --ui --ui-host=0.0.0.0 --ui-port=8080`
  - to replay a recording: `npx playwright show-trace <path to trace.zip>` and
    `npx playwright show-report`
- The report must state which mode was really used and the trace paths.

## A3. Frontend gate (MUST pass before every checkpoint report)

- `npm run check` in `cosmetics-video-qc/frontend` (unit tests + lint + build)
  must pass with **0 errors**, and the report must state the result.
- `npm run build` must be run with **dummy** values, never live ones:
  `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` = `https://build-dummy.supabase.co`;
  the three Supabase keys = `build-dummy-*`; `S3_*` all empty;
  `ON_DEMAND_WAKE=local`.
- Report any **new** warning that comes from code you changed. Warnings from
  other areas are named as pre-existing.
- The build is the only gate that catches a named import a module does not
  export. At CHECKPOINT 12 `src/lib/productIntel/dashboard.js` imported
  `acceptsMatch` from `./data.js`, where it is never re-exported (it lives in
  `./kpi.js`). Unit tests did not import that module, ESLint has no
  `import/named` rule, and every Dashboard Playwright test `route()`d the
  endpoint, so lint, unit tests and Playwright were all green while the hosting
  build failed. Never skip the build.
- A client module (`"use client"` tree) must never import a module that pulls in
  `node:*` APIs (`child_process`, `fs`) or other server-only code. Move shared
  constants into a dependency-free module instead.

## A4. Backend gate (MUST pass before every checkpoint report)

- `ruff check --config ruff.toml backend scripts eval` from the repo root **and**
  `ruff check .` from `backend/` - both must pass. Do not delete scratch files to
  make ruff pass; exclude them in `ruff.toml`.
- Full backend suite: `python -m pytest` must pass. Name any environmental
  failure (for example, an external account out of credit) and why it is not
  caused by the change.
- `python eval/run_golden.py --dry-run` must pass.
- A constant mirrored in Python and JavaScript (scan budgets, thresholds, retry
  limits) needs a parity test so the two cannot drift.
- Any new background write (progress, heartbeat, telemetry) must be throttled,
  best-effort, must never raise into the job it observes, and must tolerate a
  missing column or table.

## A5. Migrations

- If a change adds a migration, **apply it** with `python -m db.migrate`:
  1. print the target database first (masked project ref only, never keys),
  2. run `--status` / dry-run and list every pending migration,
  3. apply only additive, idempotent, non-destructive pending migrations,
  4. verify with a read-only query and paste the result.
- If anything other than the expected migration is pending, stop and list it.
- Never run a `_down.sql`. Never re-apply **migration 031**: it was applied by
  hand, verified, and is recorded in the ledger. Do not touch **migration_014**.
- If nothing is pending, say "no migrations".

## A6. Commits

- Work on a feature branch. If the current branch is `main` or `master`, stop and
  ask.
- Commit **one stage at a time**, after that stage passes its checks, with a
  clear conventional message (`feat:`, `fix:`, `chore:` ...). Only the files of
  that stage.
- **Never stage** `.env*`, `.commandcode/`, zip files, `test-results/`,
  `playwright-report/`, or output under `data/scratch/`.
- Push only if the branch already has an upstream. Never merge.
- End every task with `git status` and `git log --oneline -n 12`.

## A7. Secrets

- Never print, copy, log or paste a value from `.env`, `.env.local` or any secret
  store, in code, tests, reports or commit messages.
- Redact tokens and keys in logs and error text.
- Do not include `.env*` files in any archive that is shared outside the repo.

## A8. Standing data and safety rules

- **Never delete or truncate any row** without asking and getting written
  approval. Propose cleanups; never run them. Disclose any deletion or manual
  data fix immediately.
- **Long jobs** (rematching, scans) run in the background with resume support,
  never in a foreground command that can time out. Batches must be idempotent.
- **No merge, no deploy, no Fly command, no wake, no schedule, no Apify or other
  paid-API spend** without written approval. (Tests must not make live paid
  calls.)

## A9. Report format

**Be brief. Keep every fact the owner needs; cut everything else** (fewer output
tokens). This applies to plans, confirmations and final reports.

- Use short tables and one-line bullets. One line per file ("path: what changed").
- Do not restate the task, the rules or the plan you were given.
- Do not paste code, logs or full test output unless something failed. Give
  counts (for example "2640 passed, 0 failed"), not lists of passing tests.
- Do not narrate each screenshot. One line per viewport, and only say what is
  wrong, or "clean".
- Prose only for deviations, risks and decisions that need the owner.
- Never drop: files changed, gate results with counts, commit hashes, migration
  status, findings with evidence paths, what the owner must apply, and any
  deviation from these rules.
- Aim for about 40 lines for a normal task. Answer a question in a few lines.

Every task ends with:

1. Files changed, grouped as backend / frontend / migration / tests.
2. Gate results (A3, A4) and which Playwright specs were run, in which mode.
3. Findings with severity and evidence, and what was fixed.
4. The stage commits (hashes) and the migration status.
5. **What the owner must apply**, in order. Default order: migrations, deploy the
   worker, then deploy the frontend.
6. Any deviation from these rules, stated plainly.

---

# PART B - PRODUCT INTEL ONLY

## B1. Design consistency rule

Product Intel must look like the rest of the app, and **Competitor Intel is the
reference page**.

- Find and reuse Competitor Intel's components, classes and tokens first.
- Do **not** restyle from scratch.
- Do **not** edit Competitor Intel files, shared components, `NavLinks.jsx` or
  `globals.css`.
- If a style exists only inside a Competitor Intel file, copy the pattern into
  the Product Intel scope (`.pi-shell`) rather than editing the original.
- Prove it with a Playwright test that compares computed styles (height, padding,
  border radius, font family, size, weight, background, border colour) of each
  Product Intel button, tab and chip with its Competitor Intel counterpart.

## B2. Product Intel data rules

- The `product_intel_*` review audit table is **append-only**: propose, never
  run, any cleanup.
- **The server never fetches or stores images.** Images are shown by the browser
  from the stored URL only.
- Fix only bugs inside Product Intel; report anything else.

## B3. Product Intel checkpoint tools

- `scripts/checkpoint_preflight.ps1` runs unit tests, lint, the build and the
  Product Intel + Dashboard Playwright specs, in that order. `-SkipBuild` exists
  for iteration only and is **not** acceptable for a checkpoint.
- `tests/productIntelImports.test.mjs` is the fast static guard: it fails when a
  named import from a relative module in the Product Intel trees, the API routes
  or the Dashboard section is not exported by that module.
