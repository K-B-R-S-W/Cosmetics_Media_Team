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
