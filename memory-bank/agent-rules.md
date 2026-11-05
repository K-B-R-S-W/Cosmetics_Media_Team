# Memory Bank — agent rules

The rules every phase must follow. They are also kept in `IMPLEMENTATION_PLAN.md`
(section 0) so a fresh session finds them either way.

## Rule 13 — one gate, once, at the end
`ruff check --config ruff.toml backend scripts eval`, the whole backend suite,
`npm run check` (lint + unit tests + build), `npm run e2e` (Playwright) and
`python eval/run_golden.py --dry-run` must all pass in a single run before a phase is
reported as finished.

## Rule 14 — one commit per numbered step
One commit per numbered step, committed by name, with what proves it (test counts,
screenshots, live numbers) in the message. Exactly one progress-log line per phase.

## Rule 15 — a UI change is not done until Playwright proves it (added 2026-11-05, P4.2)
Any change to a component, page, style or copy that renders is finished only when:
1. a Playwright test has been written or updated for it and run green;
2. the test drives the real page in a browser with the network mocked by fixtures;
3. a screenshot of every state touched is saved at 1440x900, 1024x768 and 390x844
   (`frontend/test-results/screens/<step>/`);
4. the screenshots are opened with an image viewer and each is described in one line
   (wrong or right) in the final report, which also lists them.

"Unit tests and build pass" is not evidence that a UI works. If the page cannot be
reached by Playwright without weakening production auth, stop and report it instead.
