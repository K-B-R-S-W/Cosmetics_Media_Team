# Product Intel — design review (updated at CHECKPOINT 8)

Source: 31 screenshots under `docs/product-intel/screenshots/` (1440, 820 and
390 px; six tabs loaded, plus loading, empty, error, three dialogs and an
expanded price row), taken with `frontend/e2e/product-intel-visual.spec.mjs`.
Every page also runs automated checks: console errors, failed Product Intel
requests, body horizontal overflow, clipped text, controls outside the viewport,
unlabelled controls, and possible low contrast. Results are in
`design-checks.json`.

Status: the six-tab visual test passes at all three widths. **Zero body
horizontal overflow at 390, 820 and 1440.**

## Fixed at CHECKPOINT 8

| # | Page | Width | Screenshot | Severity | Was | Now |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | Tab strip | 390 / 820 | `390-changes-loaded.png`, `820-prices-loaded.png` | Medium | Six tabs did not fit; there was no cue that later tabs existed, and the selected tab could be off-screen. | Right-edge fade that disappears at the end of the strip, and the selected tab scrolls itself into view on load and on change (`page.jsx`). |
| 3 | Brand Presence | 390 | `390-brands-loaded.png` | Medium | The 1,100 px matrix scrolled with no explanation; competitor columns looked absent. | Kept the matrix (it is a genuine row-by-column comparison) and added a visible "Scroll sideways for the other stores" hint under it. A one-card-per-brand alternative was rejected because the product is a matrix comparison and a card view loses the column-to-column scan. |
| 4 | Price Changes | 390 | `390-changes-loaded.png` | Medium | A 1,100 px table cut the timestamp and hid Stock/Scan. | One card per event below 700 px: event + time + store, product, previous/current/stock/scan, source and History. The table returns at 701 px and up. |
| 5 | Price Comparison | 820 | `820-prices-loaded.png` | Low | The table stayed in table mode and cut "Cheapest available". | Card view below 900 px, so no column can be cut at tablet width. |
| 6 | Price Comparison | 1440 | `1440-prices-loaded.png` | Low | Unit price and Confidence were half cut at the right edge. | Shell widened to 1560 px and the table minimum reduced to 1,040 px: Unit price and Confidence are fully visible. |
| 7 | Review evidence | 390 | `390-review-loaded.png` | Low | Four evidence columns were cramped and "Manufacturer code" wrapped mid-word. | The evidence table is clipped to its card, uses fixed layout and wraps cells at 9 px on phones, so it can never widen the page. |
| 8 | Stores & Scans | 390 | `390-stores-loaded.png` | Low | The scan-history table overflowed its card and truncated the mode and scan id. | One card per scan below 700 px: id, time, mode/scope, summary, duration, requests, cost, errors. |

## Open issues

| # | Page | Width | Severity | Issue | Proposed fix |
| --- | --- | --- | --- | --- | --- |
| 9 | Brand Presence | 390 | Low | The matrix still needs sideways scrolling; the hint is visible but the competitor columns are still off-screen on first paint. | If mobile brand work becomes a priority, add a per-brand drill-down that lists stores vertically (the brand detail panel already does this when a brand is tapped). |
| 10 | All tabs | all | Info | The sidebar shows "SYSTEM OFFLINE / database_unavailable" in every screenshot. That is the pre-existing production worker state, unrelated to Product Intel. | No action in Product Intel. |

## What looked right

- Header, Scan button, Strict/Expanded and "updated Ns ago" + Refresh are
  consistent on all six tabs at all three widths.
- KPI cards stack to one column at 390 px with labels and denominators intact.
- The scan dialog fits 1440 px, and the "This is a long scan: watsans.lk (1h
  19m)" note is readable next to the cost line.
- The progress and How-matching-works dialogs both render with a visible close
  control.
- Barcode-conflict review shows the evidence table with Confirm Match disabled
  and the explanation below the actions.
- Focus is visible after Tab on tabs and dialogs; no control lacks a label.

## Method notes

- Clipped-text detection flags only `overflow: hidden` elements whose content is
  wider than the box, so table scrollers are not miscounted as clipping.
- Body overflow is asserted, not advisory: the six-tab test fails if it appears.
  It caught two real regressions during this pass (a 5 px store-bar overflow, and
  a 478 px review evidence-table overflow) and both were fixed.
- Possible-low-contrast is heuristic (computed colour, alpha >= 0.55, relative
  luminance < 0.28) and reported nothing above the threshold.
