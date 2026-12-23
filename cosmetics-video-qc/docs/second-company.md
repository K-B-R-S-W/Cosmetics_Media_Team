# Running a second company on the same code

One repository, one deployment per company. Nothing is copied. A company is a set of
accounts plus an env file kept OUTSIDE git:

| Piece | Per company |
|---|---|
| Supabase project | own, never shared |
| Fly app + deploy token | own (`<company>-media-worker`) |
| Tigris bucket + access key | own |
| Vercel project | own, same GitHub repo |
| GitHub Environment | own (`production` = Cosmetics, `supplement-vault`) |
| API keys (Gemini, Apify, ...) | own |
| `COMPANY_KEY` | `cosmetics` / `supplement-vault`; must match the database label |

The guard (`backend/company_guard.py`, `python -m db.company_init`) refuses to run when
`COMPANY_KEY` does not match the key stored in that database.

## Run a command against one company's database

Load that company's env file first. Never rely on `backend/.env` (that is Cosmetics).
`python -m db.company_init <company>` prints the stored key; a mismatch is refused.

## Fly (run by the owner; this repo never calls Fly on its own)

```
fly auth whoami                       # make sure this is the right account
fly apps create <company>-media-worker -o <org>
fly tokens create deploy -a <company>-media-worker     # -> FLY_API_TOKEN (Vercel) and the GitHub secret
```

Create the single worker Machine as described in `docs/fly-worker-image.md`, replacing the app
name with the company's. Put its id in `FLY_WORKER_MACHINE_ID` on Vercel.

## Tigris bucket

Dashboard: new unique lowercase name, Snapshot off, Object Lock off, Public off, Single region
`sin`, Standard tier, global user metadata off. Create an access key limited to this bucket
(Editor). Set `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_CORS_ORIGINS`
(the company's Vercel URL). Then `python -m storage.s3 --configure` with that company's env.

## Vercel

New project from the same GitHub repo, root directory `cosmetics-video-qc/frontend`. Add the
company's frontend env (Supabase URL and three keys, `ADMIN_OVERRIDE_KEY`, `CRON_SECRET`,
`PREDICTION_CHECKPOINT_CRON_SECRET`, `FLY_API_TOKEN`, `FLY_APP_NAME`, `FLY_WORKER_MACHINE_ID`,
`S3_*`, `COMPANY_KEY`, `ON_DEMAND_WAKE`).

## GitHub (worker deploys)

`.github/workflows/deploy-worker.yml` runs one job per Environment. For the second company
create the Environment `supplement-vault`, then add:

- secret `FLY_API_TOKEN`: the deploy token of THAT company's app only;
- variable `FLY_APP`: that company's app name.

An Environment with no `FLY_APP` is skipped. A non-production Environment can never deploy to
`cosmetics-media-worker` (the job fails). `image_tag` on a manual run applies to every
configured company, so leave it empty unless only one company is configured.

## First database setup (empty Supabase)

1. `python -m db.init_db --apply-migrations` (base schema + 021-023)
2. `python -m db.migrate --bootstrap-ledger`, then `--backfill`
3. `python -m db.migrate --apply --allow-reviewed` for each pending file; a file that owns its
   own BEGIN/COMMIT (009 and others) is applied with `python -m db.init_db --apply db/<file>` and
   recorded with `python -m db.migrate --record <file> --note "..."`
4. `python -m db.company_init <company> --apply`
5. `python -m db.company_init <company> --remove-seed-stores --apply` (migration 032 seeds
   Cosmetics' store list; a company that is not Cosmetics removes it)

## Branding

Name, logo, favicon and accent colours come from env. With none set, the app is Cosmetics.lk.

- Vercel (inlined at build time, redeploy after a change): `NEXT_PUBLIC_BRAND_NAME`,
  `NEXT_PUBLIC_BRAND_DOMAIN`, `NEXT_PUBLIC_BRAND_COLOR`, `NEXT_PUBLIC_BRAND_COLOR_DEEP`
  (both `#RRGGBB`), `NEXT_PUBLIC_BRAND_LOGO_SVG_B64` (base64 of the SVG).
- Fly worker secrets, for the name and logo printed on PDF reports: `BRAND_NAME` and
  `BRAND_LOGO_SVG_B64` (the same value as the website's logo). Without the logo secret another
  company's PDFs show no logo; they never show the Cosmetics.lk one.
- `e2e/company-branding.spec.mjs` checks whichever brand is set in the shell it runs in.
