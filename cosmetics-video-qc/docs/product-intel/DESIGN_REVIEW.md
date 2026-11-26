# Product Intel — design review (CHECKPOINT 7)

Source: 31 screenshots under `docs/product-intel/screenshots/` (1440, 820 and 390
px; six tabs loaded, plus loading, empty, error, three dialogs and an expanded
price row), taken with `frontend/e2e/product-intel-visual.spec.mjs`. Every page
also ran automated checks: console errors, failed Product Intel requests, body
horizontal overflow, clipped text, controls outside the viewport, unlabelled
controls and possible low contrast. Results are in `design-checks.json`.

The six-tab visual test passes at all three widths after the one fix below.

## Fixed in this checkpoint

| # | Page | Width | Screenshot | Severity | Issue | Fix |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Overview | 390 | `390-overview-loaded.png` | Medium | The store price-position rows overflowed the body by 5 px (`395 > 390`) because the grid had fixed 120 px and 150 px columns plus 16 px gap. | Replaced with `minmax()` columns and a mobile rule that narrows them; body width now fits at 390 px. |

## Open issues

| # | Page | Width | Screenshot | Severity | Issue | Proposed fix |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | Tab strip (all tabs) | 390 | `390-overview-loaded.png`, `390-brands-loaded.png` | Medium | Six tabs cannot fit 390 px. The strip scrolls horizontally but there is no visible affordance, so Price Changes, Review Queue and Stores & Scans look absent. The active tab can also be off-screen on load. | Hide the scrollbar-free strip behind a "More" overflow, or make the strip two rows on mobile. Until then, add a right-edge fade and auto-scroll the selected tab into view. |
| 3 | Brand Presence | 390 | `390-brands-loaded.png` | Medium (known gap) | The matrix keeps its 1,100 px minimum width and scrolls inside its container, so competitor columns are off-screen with no cue. Brand cell text is legible; column headers are not visible without scrolling. | Keep the matrix but add a sticky first column (it is sticky already) plus a "scroll for stores" hint on mobile, or show one competitor per card under the brand on narrow widths. |
| 4 | Price Changes | 390 | `390-changes-loaded.png` | Medium (known gap) | The event table has a 1,100 px minimum and scrolls sideways; on 390 px the timestamp column is cut and the "stock" and "scan" columns are unreachable without horizontal scrolling. | Convert each event to a card (date + event on one line, product + prices beneath) below 700 px, mirroring the Price Comparison cards. |
| 5 | Price Comparison | 820 | `820-prices-loaded.png` | Low | At tablet width the table stays in table mode and the "Cheapest available" column is cut at the right edge; the horizontal scroller exists but the cut column looks broken. | Raise the card breakpoint to 900 px, or keep the table but reduce the minimum width and let the cheapest column wrap to two lines. |
| 6 | Price Comparison | 1440 | `1440-prices-loaded.png` | Low | The same table clips "Unit price" at the right edge at 1440 px when the Difference column is wide. | The container scrolls, but the column is only half visible; widen the shell to 1560 px or shorten the unit-price label to "LKR/100ml". |
| 7 | Review Queue | 390 | `390-review-loaded.png` | Low | Confirm/Reject/Different Variant buttons fit, but the evidence table's four columns are cramped and "Manufacturer code" wraps mid-word. | Give the evidence table its own horizontal scroller on mobile, or stack it as label/value rows. |
| 8 | Stores & Scans | 390 | `390-stores-loaded.png` | Low | The store cards are good, but the Scan history table at the bottom overflows its card and truncates "Full Catalogue Discovery" and the scan id. | Same treatment as Price Changes: card per scan below 700 px. |
| 9 | All tabs | all | — | Info | The sidebar's "SYSTEM OFFLINE" badge shows `database_unavailable` on every screenshot. This is the pre-existing production worker status and is unchanged by Product Intel; it is noise in screenshots only. | No action in Product Intel. |

## What looked right

- Header, Scan button, Strict/Expanded control and the "updated Ns ago" +
  Refresh row are consistent on all six tabs and all three widths.
- KPI cards stack cleanly to one column at 390 px and keep their labels and
  denominators; no clipped numbers.
- The scan dialog fits 1440 px with the store table, cost line and the
  "This is a long scan: beautyharbour.lk (13m 30s)" note readable.
- The progress dialog and the How matching works dialog both render with a
  visible close control and readable type.
- Barcode-conflict review shows the evidence table, "Confirm Match" disabled,
  and the explanatory sentence below the actions.
- Focus is visible after Tab on dialogs and tabs; no control lacks a label.

## Method notes

- Clipped-text detection flags only elements with `overflow: hidden` whose
  content is wider than the box, so table scrollers are not counted as clipping.
- "Possible low contrast" is heuristic (computed colour with alpha >= 0.55 and
  relative luminance < 0.28); it did not report anything above the threshold of
  three hits on any page.
- Body overflow is asserted, not advisory: the six-tab test fails if it appears.
- Screenshots total 6.78 MB as PNG, so they are **not committed**. A compressed
  WebP set (1.04 MB) is zipped at `E:\kilo-tmp\product-intel-screenshots.zip`.
