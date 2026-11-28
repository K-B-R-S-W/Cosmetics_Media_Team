# Project rules (Product Intel and the whole app)

These rules are binding for every change in this repository. They supplement the
step instructions in the active checkpoint and never override them.

## 1. UI testing rule

Every UI change, and before every UI checkpoint, must be tested like this:

1. **Run Playwright with trace, screenshot and video recording on** for every
   test (`trace: "on"`, `screenshot: "on"`, `video: "on"`).
2. **A shared fixture fails the test, or logs a finding,** on:
   - console errors and warnings,
   - uncaught page errors,
   - failed requests,
   - any HTTP 4xx or 5xx response,
   - hydration errors,
   - broken images.
3. **Run against real data** (the production-backed local app), not only
   fixtures, at **1440, 820 and 390 px**, for every tab, dialog, empty, loading
   and error state.
4. **Open the screenshots and traces yourself** and review layout, overflow,
   clipped text, wrong numbers and unreadable states. Green tests alone are not
   enough.
5. **List every finding** with severity, evidence (screenshot or trace path) and
   a proposed fix.
6. **Give the exact command to watch it** (`npx playwright test --ui`) and the
   trace path.
7. **No silent blanks.** Every lazy or expandable area (expanded rows, dialogs,
   drawers, tabs) must end in exactly one of: data, an explicit empty message, or
   an error with a retry. A test must expand the first 30 rows of every table on
   real data and fail if any expanded area is blank or still shows a loading text
   after 10 seconds.

## 2. Design consistency rule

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

## 3. Standing data rules

- **Never delete or truncate any row**, including `product_intel_*` tables,
  without asking and getting written approval. The review audit table is
  append-only: propose, never run, any cleanup. Disclose any deletion or manual
  data fix immediately.
- **Long jobs** (rematching, scans) run in the background with resume support,
  never in a foreground command that can time out. Batches must be idempotent.
- **Before each change set**, list the files to add or change and what changes in
  each. Fix only bugs inside Product Intel; report anything else.
- **The server never fetches or stores images.** Images are shown by the browser
  from the stored URL only.
- Do not apply or record **migration 031**; do not touch **migration_014**.
- **No merge, no deploy, no Fly command, no wake, no schedule, no Apify spend**
  without written approval.

## 4. Build gate (MUST pass before every checkpoint report)

`npm run build` in `cosmetics-video-qc/frontend` must pass with **0 errors**, and
the checkpoint report must state the result. This is not optional and not a
"nice to have".

It is the only gate that catches a named import a module does not export. At
CHECKPOINT 12 `src/lib/productIntel/dashboard.js` imported `acceptsMatch` from
`./data.js`, where it is only imported for internal use and never re-exported
(it lives in `./kpi.js`). Unit tests did not import that module, ESLint has no
`import/named` rule, and all five Dashboard Playwright tests `route()` the
endpoint — so lint, unit tests and Playwright were all green while the hosting
build failed.

Rules:

- Run the build with **dummy** values, never live ones:
  `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` = `https://build-dummy.supabase.co`;
  the three Supabase keys = `build-dummy-*`; `S3_*` all empty;
  `ON_DEMAND_WAKE=local`.
- Report any **new** warning that comes from Product Intel code. Warnings from
  other areas are named as pre-existing.
- `scripts/checkpoint_preflight.ps1` runs unit tests, lint, the build and the
  Product Intel + Dashboard Playwright specs in that order. `-SkipBuild` exists
  for iteration only and is **not** acceptable for a checkpoint.
- `tests/productIntelImports.test.mjs` is the fast static guard: it fails when a
  named import from a relative module in the Product Intel trees, the API routes
  or the Dashboard section is not exported by that module.
