# F-28 — `react-hooks/exhaustive-deps` remediation plan (RUN 11b)

Status: **plan only, no code changed.** Prepared at the end of RUN 11b.
17 warnings, 7 files. Lint gate today: `0 errors, 115 warnings`.
(RUN 15 / F2-13 corrected the file count from 6 to 7: the document's own sections name
seven files. Re-measured on this branch with `npx eslint` per file:
analyzer/page.jsx 2, competitors/page.jsx 5, PostLinkingPanel.jsx 1,
AdDetailsDialog.jsx 4, SocialKpi.jsx 2, GrowthDialog.jsx 1, LeaderboardCard.jsx 2.)

Every entry below was read at the cited line, not inferred from the message.

## How to read the "class"

| Class | Meaning | Risk of getting it wrong |
|---|---|---|
| **A — stale closure** | the effect calls a function that closes over state; the effect does not re-run when that state changes, so it acts on an old value | the UI silently shows/acts on stale data |
| **B — identity churn** | the value is rebuilt every render, so a `useMemo` dependency list can never settle | wasted recompute, or a memo that never hits |
| **C — intentional mount-only** | the effect is deliberately run once; the missing dep is stable by design | adding it would re-run a poll/restore and change behaviour |

## The 17 warnings

### `src/app/analyzer/page.jsx`

| # | line | missing dep | class | state it actually reads | safest fix |
|---|---|---|---|---|---|
| 1 | 309 | `pollJobStatus` | C | `pollJobStatus(jobId, platforms)` clears `pollIntervalRef` and starts a 2 s status poll; it closes over `stages.length` and a set of setters | **Ref pattern.** Keep the effect `[]` and call `latestPollJobStatusRef.current?.(…)`, assigning the ref in a separate `useEffect` that runs before it. Adding the dep would restart the poll on every render. |
| 2 | 409 | `loadActiveJobs` | C | 5 s shared-list poll + `visibilitychange`; closes over the active-job id set and setters | **Ref pattern**, same as #1. Alternative: `useCallback` with an empty list — but it calls `loadHistory`, so the same treatment must be applied to that too. |

> RUN 11 attempted the ref pattern here and hit `ReferenceError: Cannot access … before
> initialization` because the ref was assigned during render, above the `const`
> declaration. The fix is to assign **inside an effect** declared **before** the
> consuming effect (React runs effects in declaration order), not during render.

### `src/app/competitors/page.jsx`

| # | line | missing dep | class | state it reads | safest fix |
|---|---|---|---|---|---|
| 3 | 460 | `fetchCompetitorData` | A | `pageSize`, `sort`, `offset`, `scope` (all already in the dep list) plus `platform` (also present) — the fetcher reads exactly the values the list already names | **Move the call's arguments explicit and add nothing**: the dep list is already complete for the *state*; the warning is only about the function identity. Convert `fetchCompetitorData` to `useCallback` with `[pageSize, sort, offset, scope]` and add it to the list. Net behaviour: unchanged, warning gone. |
| 4 | 475 | `fetchAdCounts` | A | `scope` only | `useCallback` with `[scope]`; dep list becomes `[scope, fetchAdCounts]`. Behaviour unchanged. |
| 5 | 482 | `adsLoaded`, `fetchCompetitorAds` | A | `adPlatform`, `adStatus`, `scope`, `adsLoaded` | `useCallback` on `fetchCompetitorAds` with `[adPlatform, adStatus, scope]`, then the list is `[activeTab, adPlatform, adStatus, scope, adsLoaded, fetchCompetitorAds]`. `adsLoaded` must be added: it gates the skeleton, so a stale value shows a skeleton over loaded data. |
| 6 | 498 | `fetchCompetitorAds`, `fetchCompetitorData` | C+A | poll interval + the two fetchers | Same `useCallback`s from #3/#5, then add both to the list. The poll already re-creates on the 9 state values, so adding the (now stable) functions does not add restarts. |
| 7 | 509 | `fetchAdCounts`, `fetchCompetitorAds`, `fetchCompetitorData` | C+A | `visibilitychange` refetch | Same three `useCallback`s. |

Ordering matters: #3, #4 and #5 must land **first**; #6 and #7 then become mechanical.
One commit per fetcher, so a regression is attributable.

### `src/app/components/PostLinkingPanel.jsx`

| # | line | missing dep | class | state it reads | safest fix |
|---|---|---|---|---|---|
| 8 | 86 | `fetchCheckpoints` | A | `predictionRunId`, `jobId` (both already in the list) | `useCallback` with `[predictionRunId, jobId]`, then add it. This one is a genuine correctness nit: on a job switch the effect re-runs and calls the *current* fetcher, which already reads the new ids, so behaviour is correct today — the fix is hygiene plus future-proofing. |

### Class B (memo identity) — no behaviour bug, so lowest priority

| # | file:line | value rebuilt every render | safest fix |
|---|---|---|---|
| 9–12 | `competitors/AdDetailsDialog.jsx:96` (4 warnings, one per consuming memo at 103/107/108/109) | `details` | Wrap the `details` expression in `useMemo`. It is derived from props only, so the dep list is short and static. One change clears all four. |
| 13 | `competitors/SocialKpi.jsx:252` | `rows` | `useMemo` around the derivation, or move it inside the consuming memo at 312. |
| 14 | `competitors/SocialKpi.jsx:254` | `months` | Move **inside** the memo callback at 312 (the linter's own second suggestion) — it is only used there. |
| 15 | `components/GrowthDialog.jsx:51` | `snapshots` | `useMemo`. |
| 16–17 | `components/LeaderboardCard.jsx:484` (2 warnings: memos at 494 and 495) | `rows` | `useMemo`. |

Class B items are pure recompute: they cannot show wrong data. Do them last, in one
commit, with a screenshot check that the ad dialog, KPI table, growth dialog and
leaderboard render identically.

## Proposed run shape

| Step | Scope | Gate |
|---|---|---|
| 1 | `AdDetailsDialog`, `SocialKpi`, `GrowthDialog`, `LeaderboardCard` (class B, items 9–17) | lint drops to 8; visual screenshots unchanged |
| 2 | `PostLinkingPanel` (item 8) | lint 7 |
| 3 | `competitors` #3, #4, #5 (three commits, one per fetcher) | lint 4 |
| 4 | `competitors` #6, #7 (now mechanical) | lint 2 |
| 5 | `analyzer` #1 and #2 (ref pattern, assigned inside an effect declared first) | lint 0 → then flip the rule from `warn` to `error` |

Each step needs: the existing unit suite, `npm run build`, and the two Playwright specs
that cover the touched area (`p25-ui`, `settings-p19`, `part-c-report-p39`,
`shared-live-view-r8` for the analyzer poll, `social-kpi-*` for the KPI table).

**Do not** flip `no-unused-vars` to `error` in the same run: 98 unrelated warnings
remain (115 total minus these 17 — RUN 15 corrected the earlier "105"), and mixing them
makes a regression impossible to attribute.
