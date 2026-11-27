# Product Intel, design review (updated at CHECKPOINT 9)

Source: 31 screenshots under `docs/product-intel/screenshots/` (1440, 820 and
390 px; six tabs loaded, plus loading, empty, error, three dialogs and an
expanded price row), taken with `frontend/e2e/product-intel-visual.spec.mjs`.
Every page also runs automated checks: console errors, failed Product Intel
requests, body horizontal overflow, clipped text, controls outside the viewport,
unlabelled controls, and possible low contrast. Results are in
`design-checks.json`.

Status: the six-tab visual test passes at all three widths. **Zero body
horizontal overflow at 390, 820 and 1440.** The Next.js development badge is
hidden for the capture run only, so it never covers content in a screenshot, and
no Strict/Expanded control exists anywhere.

## Before / after at CHECKPOINT 9

The before screenshots are the CHECKPOINT 8 set; the after screenshots are the
current set, captured by the same spec at the same widths.

| # | Item | Before | After |
| --- | --- | --- | --- |
| 1 | Price Changes, stock event | A "Sold out" row showed a price delta of **LKR 0 (0.0%)** and a raw `in_stock` / `out_of_stock` value | Shows the stock transition, **In stock → Out of stock**, in the table and in the mobile card. No price delta is rendered for a stock event. |
| 2 | Friendly labels and scan dates | Raw `in_stock` / `out_of_stock`, and a truncated raw id such as `scan-1` as the scan label | `In stock` / `Out of stock`, and the scan **date** with the id moved to a tooltip and kept in Scan history |
| 3 | Brand Presence at 390 px | A tiny "scroll sideways" hint over a 1,100 px matrix, with the competitor columns effectively invisible on first paint | **One card per brand** listing each store's `in stock / products` count; the matrix is kept at 701 px and up |
| 4 | Next.js dev badge | Covered content in the bottom-left of every screenshot | Hidden for the screenshot run only, and asserted that no Strict/Expanded toggle appears |

Item 3 chose the card view over the hint. The matrix was a genuine
column-to-column comparison at tablet and desktop, but at 390 px it showed only
the sticky brand column, so the cards carry the actual data (per-store product
and in-stock counts) instead of a hint that data exists off-screen.

## Fixed earlier (CHECKPOINT 8)

| # | Page | Width | Severity | Was | Now |
| --- | --- | --- | --- | --- | --- |
| 2 | Tab strip | 390 / 820 | Medium | Six tabs did not fit, no cue later tabs existed, selected tab could be off-screen | Right-edge fade that disappears at the end of the strip, and the selected tab scrolls itself into view |
| 3 | Brand Presence | 390 | Medium | 1,100 px matrix scrolled with no explanation | Superseded by the CHECKPOINT 9 card view |
| 4 | Price Changes | 390 | Medium | 1,100 px table cut the timestamp and hid Stock/Scan | One card per event below 700 px; the table returns at 701 px |
| 5 | Price Comparison | 820 | Low | Table mode cut "Cheapest available" | Card view below 900 px, so no column can be cut |
| 6 | Price Comparison | 1440 | Low | Unit price and Confidence half cut at the right edge | Shell widened to 1560 px and the table minimum reduced to 1,040 px: both fully visible |
| 7 | Review evidence | 390 | Low | Four evidence columns cramped, "Manufacturer code" wrapped mid-word | The evidence table is clipped to its card, fixed layout, wraps at 9 px on phones |
| 8 | Stores & Scans | 390 | Low | Scan-history table overflowed its card | One card per scan below 700 px |

## Open issues

| # | Page | Width | Severity | Issue | Proposed fix |
| --- | --- | --- | --- | --- | --- |
| 9 | Brand Presence | 701-1100 | Low | Between 701 px and about 1,100 px the matrix still scrolls sideways, now with the hint visible | Lower the card breakpoint to 900 px if this width matters; not done now because the matrix is usable with a visible hint and one scroller |
| 10 | Price Comparison | 701-899 | Low | Card view is used until 899 px, so a wide tablet does not get the table | Intentional per item 5; revisit after real tablet use |
