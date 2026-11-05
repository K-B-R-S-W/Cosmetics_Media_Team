# Weekly TikTok brand search — what a scheduled job must run

P5.2 made the TikTok competitor-ad capture an automatic per-competitor brand search (the same
search a person does in TikTok's Creative Center by hand). This file is the operating note
for running it on a schedule. **No cron entry and no systemd timer is installed by the code
base** — the commands below are what an operator would add.

## The command

```bash
cd <repo>/cosmetics-video-qc/backend
python -m competitors.tiktok_ads --sweep
```

* `--sweep` runs the brand search once and prints the status JSON plus one line:
  `TikTok brand search: 36 keywords, 1 competitors with ads, $0.12 spent`.
* `--dry-run` prints the plan (every competitor's keywords, the 180/30-day window and the
  published price of one run) and calls no actor. It costs nothing.
* `--sweep --wide` runs the old three-list ranked sweep instead (3 runs, about $0.60); the
  same sweep also runs inside a progress check when `TIKTOK_ADS_WIDE_SWEEP=1`.

The backend needs `.env` in `cosmetics-video-qc/backend` (it is loaded by the module), and the
process needs the same environment the rest of the backend uses.

## Environment variables (names only)

| Name | Required | Meaning |
|---|---|---|
| `APIFY_API_TOKEN_TIKTOK_ADS_1` | yes | the SilentFlow TikTok Creative Center actor token (a `_2` slot exists as a spare) |
| `TIKTOK_ADS_ENABLED` | for the in-app check | `1` makes the "TikTok ads" step of **Check progress** run the search |
| `TIKTOK_ADS_SWEEP_BUDGET_USD` | no | hard ceiling for one sweep, default `1.00`; checked against the published price of the NEXT run |
| `TIKTOK_ADS_SEARCH_MAX_ITEMS` | no | ads one run may return, default `20` (cost grows at about $0.0025/ad) |
| `TIKTOK_ADS_WIDE_SWEEP` | no | `1` also runs the old three-list ranked sweep (off by default) |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | yes | where `competitors`, `competitor_ads` and `scraper_runs` live |
| `ADYNTEL_*` | no | the separate Spark-ad source; it runs only inside a progress check |

Never commit real values; `backend/.env.example` documents every name with an empty value.

## Expected cost

* One sweep = one actor run per competitor. With the 16 competitors and 2-3 keywords each
  that is **16 runs and 36 keywords**.
* Published worst case: `16 x ($0.005 per run + 20 ads x $0.0025) = $0.88` per sweep.
* Measured: the first live sweep (180-day window) cost **$0.115** because most keyword
  rankings are small (72 ads returned in total).
* The first run per competitor uses a 180-day window; every later run uses 30 days, so a
  weekly job stays in the same range (worst case **$0.88/week**, typically well under).
* The ceiling is enforced: a sweep stops before the run that would cross
  `TIKTOK_ADS_SWEEP_BUDGET_USD` and the status names every competitor it did not reach.

## Linux cron

```cron
# Every Monday 03:20, log to a file, one run (the script itself never loops).
20 3 * * 1 cd /srv/cosmetics-video-qc/backend && /usr/bin/python3 -m competitors.tiktok_ads --sweep >> /var/log/cosmetics/tiktok-ads.log 2>&1
```

## systemd timer

`/etc/systemd/system/tiktok-ads.service`

```ini
[Unit]
Description=Cosmetics.lk weekly TikTok brand search
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/srv/cosmetics-video-qc/backend
EnvironmentFile=/srv/cosmetics-video-qc/backend/.env
ExecStart=/usr/bin/python3 -m competitors.tiktok_ads --sweep
```

`/etc/systemd/system/tiktok-ads.timer`

```ini
[Unit]
Description=Run the TikTok brand search every Monday at 03:20

[Timer]
OnCalendar=Mon 03:20
Persistent=true

[Install]
WantedBy=timers.target
```

Enable with `systemctl daemon-reload && systemctl enable --now tiktok-ads.timer` and check
with `systemctl list-timers tiktok-ads.timer` / `journalctl -u tiktok-ads.service`.

## How the existing scheduler could call it later

`competitors/scheduler.py` already runs a weekly job (`run_all()` on Sundays at 03:00 by
default, `COMPETITOR_SCHEDULE_WEEKDAY` / `COMPETITOR_SCHEDULE_HOUR`) and is **untouched by
P5.2**. To fold the brand search into it later, `run_all()` would add:

```python
from competitors import tiktok_ads
status = tiktok_ads.search_sweep()          # never raises for a provider error
print(tiktok_ads.status_line(status))
```

`search_sweep()` is the same call the CLI and the progress check use: it respects the budget
cap, the 180/30-day window and the dedupe, and it returns a dict with `keywords`,
`competitors_with_ads`, `cost_usd`, `not_searched` and `per_competitor`. The in-app
**Check progress** flow already calls it through `competitors.check_run.run_tiktok_ads_step`
(only when `TIKTOK_ADS_ENABLED=1`), so no second code path is needed.

## What a run writes

* `competitor_ads` — one row per matched TikTok ad (`platform='tiktok'`,
  `source='tiktok_creative_center'`), identity = the Creative Center ad id, so a repeated
  sweep refreshes the same row and never duplicates it. Ads that do not match a competitor
  are discarded and never stored. No spend/reach/impression figure is invented.
* `scraper_runs` — one row per sweep (`platform='tiktok_ads'`,
  `run_type='tiktok_ads_brand_search'`, `source` = the competitors that were searched,
  `status='success'`, `posts_added` = ads stored). This row is what makes the next run use
  the 30-day window, so deleting it makes the next sweep fall back to 180 days.
