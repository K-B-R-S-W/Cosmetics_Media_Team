# Where each KPI comes from

The monthly social KPIs mix two sources. Nothing in the app logs into any social account:
every public number is read from data we already scraped, and every private number is
imported by the media team from a CSV export.

## Scraped (public)

| KPI | Table | Notes |
|---|---|---|
| Followers / subscribers (Facebook, Instagram, TikTok followers; YouTube subscribers) | `competitor_profile_snapshots.followers` | The month-end value is the **last** snapshot of that month whose number is known. |
| TikTok total likes | `competitor_profile_snapshots.likes_total` | Same snapshot as the followers. |
| Posts, reels, carousels, photos (cadence and format mix) | `competitor_posts` (`media_type`, `posted_at`) | Counted per calendar month; posts/week uses the same maths as the talent board. |
| Views, likes, comments, shares per post | `competitor_posts` + `post_metric_snapshots` | Boost candidates rank the month's posts by interactions. |
| Growth over time | `post_metric_snapshots` | Written by scans, the watchlist refresh and the one-off baseline. |

Our own pages use the **same** pipeline: the `competitors` row with `is_own = true` is
scraped like any competitor, so its numbers are public too.

## Imported (CSV)

These cannot be scraped, so they are uploaded from an export and shown as
"Imported (CSV)" next to the scraped numbers:

`views`, `reach`, `viewers`, `content_interactions`, `link_clicks`, `profile_visits`,
`follows`, `ad_spend`, `messaging_conversations`, `ad_reach`.

| Thing | Table |
|---|---|
| One row per uploaded file | `kpi_imports` |
| One value per (platform, account, metric, period) | `kpi_manual_metrics` |
| Typed Forecast targets | `kpi_targets` |

Rules of the importer:

* the layout is **not guessed** — you pick the date column, map each value column to a
  metric and choose the platform and account;
* the parse validates numbers, two date formats (`2026-11-09`, `9 Nov 2026`), duplicate
  rows inside the file, and turns an empty cell into NULL (never 0);
* an existing (platform, account, metric, period) value is never overwritten silently: the
  diff is shown and the import waits for an explicit confirmation;
* money (`ad_spend`) keeps the entered value; there is no currency conversion.

## Migrations

* `backend/db/migration_021_post_metric_snapshots.sql` — post history, watchlist, `is_own`.
* `backend/db/migration_022_social_kpi.sql` — `kpi_targets`, `kpi_imports`, `kpi_manual_metrics`.

Both are additive and idempotent, with a `_down.sql` sibling, RLS enabled and access
revoked from `anon`/`authenticated`.

## Monthly Social Report (PDF)

One PDF per month for **our own accounts only** (`competitors.is_own`), built by the worker
(`backend/export/social_report_job.py`), requested from the Dashboard header ("Generate
Report", next to "Analyze Video") or the Social KPI toolbar, and queued automatically on the
1st (Sri Lanka time) by the daily competitor-scan cron.

* **Real data only.** `backend/export/social_report_data.py` computes every figure from
  `competitor_profile_snapshots`, `competitor_posts`, `kpi_targets` and `kpi_manual_metrics`.
  A missing value is `None` and prints "Not available"; nothing is zero-filled or estimated.
  One reading is not a change, so no gain is shown for it.
* **Gemini writes words only** (`backend/agents/social_report.py`). It sees the computed facts;
  every sentence is checked and dropped if it contains a number that is not in the facts. If
  Gemini is unavailable the PDF is still built, and says so.
* **Post score (0-100)** is a weighted percentile (reach 40%, interaction rate 30%, shares 15%,
  saves 15%) inside the same platform and format. A measure the platform never reports is left
  out and the rest re-weighted.
* Migration `backend/db/migration_067_social_reports.sql` (queue table `social_reports`).
* Layout lint: `backend/export/pdf_layout_lint.py` (margins, footer, overlapping text), run by
  pytest and by `frontend/e2e/social-report.spec.mjs` on the downloaded file.
