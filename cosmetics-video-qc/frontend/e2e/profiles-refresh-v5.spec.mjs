/**
 * V5 H4 — Refresh followers from Competitor Intel, the profiles result banner, the
 * third schedule checkbox, and the Social KPI "Last refreshed" hint.
 *
 * Every API is mocked: no Supabase, Apify, Fly or backend process is used.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE, PROFILE_ESTIMATE } from "./support/fixtures.mjs";
import { scheduleStatus } from "../src/lib/competitorSchedule.js";
import { shotAtAllViewports } from "./support/shots.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const cadence = (perWeek, reel, carousel, photo) => ({
  posts: perWeek * 4,
  perWeek,
  targetPerWeek: 5,
  minimumPerWeek: 4,
  onTarget: perWeek >= 4,
  mix: { reel, carousel, photo, other: 0 },
});

const kpiRow = (account, platform, metric, value, lastSnapshotAt, hasSnapshotThisMonth) => ({
  account,
  platform,
  isOwn: true,
  platformLabel: platform.charAt(0).toUpperCase() + platform.slice(1),
  metric,
  series: [{ month: "2026-11", value }],
  monthEnd: { month: "2026-11", value, change: null },
  monthEndValue: value,
  lastSnapshotAt,
  hasSnapshotThisMonth,
  change: null,
  changePercent: null,
  label: "Scraped (public)",
  imported: [],
  target: { target: null, achieved: null, gap: null },
  cadence: cadence(4, 2, 1, 1),
  engagement: 0.02,
  boostCandidates: [],
});

const KPI_ROWS = [
  kpiRow("Cosmetics.lk", "youtube", "subscribers", 51000, "2026-11-12T03:00:00Z", true),
  kpiRow("Cosmetics.lk", "facebook", "followers", 20482, "2026-10-31T03:00:00Z", false),
];

const KPI_RESPONSE = {
  month: "2026-11",
  months: ["2026-09", "2026-10", "2026-11"],
  previousMonth: "2026-10",
  targetPerWeek: 5,
  rows: KPI_ROWS,
  compareRows: KPI_ROWS,
  ownAccounts: 1,
  importCount: 0,
  generatedAt: "2026-11-10T00:00:00Z",
};

const PROFILE_SCAN = {
  runId: "profile-run-1",
  status: "completed",
  runType: "competitor_profiles",
  startedAt: "2026-11-13T00:40:00Z",
  finishedAt: "2026-11-13T00:42:00Z",
  error: null,
  results: [
    {
      competitor: "Spa Ceylon", platform: "youtube", kind: "profile", status: "ok",
      followers: 661000, posts_added: 0, ads_added: 0, skipped: false, error: null, reason: null,
    },
    {
      competitor: "angel beauty", platform: "instagram", kind: "profile", status: "empty",
      followers: null, posts_added: 0, ads_added: 0, skipped: false, error: null,
      reason: "the profile hides its follower count",
    },
  ],
  postsAdded: 0,
  costUsd: 0.016,
  cancelled: false,
  cancelRequested: false,
  stoppedReason: null,
  skippedTargets: null,
};

const INITIAL_SCHEDULE = {
  enabled: true,
  weekday: 0,
  scan_organic: true,
  scan_ads: false,
  scan_profiles: false,
  days: 7,
  last_enqueued_at: "2026-11-08T03:00:00Z",
  last_ads_enqueued_at: null,
  last_profiles_enqueued_at: null,
};

async function installProfilesMocks(page, { status = "STANDBY", scan = PROFILE_SCAN, schedule = INITIAL_SCHEDULE } = {}) {
  await installApiMocks(page, {
    posts: {
      ...POSTS_RESPONSE,
      status,
      scan,
      schedule: scheduleStatus(schedule),
      profileEstimate: PROFILE_ESTIMATE,
    },
  });
  const saved = [];
  const profileRequests = [];
  await page.route(/\/api\/competitors\/profiles(\?.*)?$/, (route) => {
    profileRequests.push(route.request().method());
    return route.fulfill(json({ success: true, enqueued: 1, runId: "profile-run-2", status: "QUEUED" }));
  });
  await page.route(/\/api\/competitors\/schedule(\?.*)?$/, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill(json({ schedule: scheduleStatus(schedule), saved: true }));
    }
    const body = JSON.parse(route.request().postData() || "{}");
    saved.push(body);
    return route.fulfill(json({
      success: true,
      saved: true,
      schedule: scheduleStatus({
        enabled: body.enabled === true,
        weekday: body.weekday,
        scan_organic: body.scanOrganic !== false,
        scan_ads: body.scanAds === true,
        scan_profiles: body.scanProfiles === true,
        days: body.days || 7,
        last_enqueued_at: body.enabled === true ? "2026-11-15T03:00:00Z" : null,
        last_ads_enqueued_at: null,
        last_profiles_enqueued_at: body.enabled === true ? "2026-11-15T03:00:00Z" : null,
      }),
    }));
  });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) => route.fulfill(json(KPI_RESPONSE)));
  return { saved, profileRequests };
}

test("Refresh followers shows the estimate, queues the run, and renders the profiles banner", async ({ page }) => {
  const errors = watchErrors(page);
  const { saved, profileRequests } = await installProfilesMocks(page);

  await page.goto("/competitors");
  await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
  await expect(page.getByTestId("refresh-followers")).toBeVisible();
  await expect(page.getByTestId("scan-trends-now")).toBeVisible();

  const summary = page.getByTestId("scan-summary-line");
  await expect(summary).toContainText("Followers refreshed: 1 updated (1 hidden count).");
  await page.getByTestId("scan-details-toggle").click();
  const details = page.getByTestId("scan-details");
  await expect(details).toContainText("661,000 followers");
  await expect(details).toContainText("Apify cost: $0.0160");
  await expect(details).not.toContainText("http");
  await page.getByTestId("scan-details-close").click();
  await expect(details).toHaveCount(0);

  await page.getByTestId("refresh-followers").click();
  const dialog = page.getByTestId("refresh-followers-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("refresh-followers-estimate")).toContainText("about $0.40");
  await expect(page.getByTestId("refresh-followers-estimate")).toContainText("60 active accounts");
  await expect(dialog).toContainText("uses Apify credit");

  await shotAtAllViewports(page, "v5-h4", "refresh-dialog");

  await page.getByTestId("refresh-followers-confirm").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/Followers refresh queued/i)).toBeVisible();
  expect(profileRequests).toEqual(["POST"]);

  await shotAtAllViewports(page, "v5-h4", "profiles-banner", async () => {
    await page.getByTestId("scan-summary-line").scrollIntoViewIfNeeded();
  });

  await page.getByTestId("schedule-control").click();
  await expect(page.getByTestId("schedule-dialog")).toBeVisible();
  const profilesCheckbox = page.getByTestId("schedule-profiles");
  await expect(profilesCheckbox).toBeVisible();
  await expect(profilesCheckbox.locator("xpath=..")).toContainText("Followers/subscribers (about $0.40)");
  await profilesCheckbox.check();
  await page.getByTestId("schedule-save").click();
  await expect(page.getByTestId("schedule-dialog")).toBeHidden();
  expect(saved).toHaveLength(1);
  expect(saved[0].scanProfiles).toBe(true);

  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
  await expect(page.getByTestId("kpi-last-refreshed").first()).toContainText("Last refreshed: 12 Nov 2026");
  await expect(page.getByTestId("kpi-stale-hint")).toContainText("No snapshot this month");

  await shotAtAllViewports(page, "v5-h4", "kpi-last-refreshed", async () => {
    await page.getByTestId("kpi-last-refreshed").first().scrollIntoViewIfNeeded();
  });
  assertNoErrors(errors);
});

test("a running profiles refresh keeps the same Stop scan control", async ({ page }) => {
  const errors = watchErrors(page);
  await installProfilesMocks(page, {
    status: "RUNNING",
    scan: { ...PROFILE_SCAN, status: "running", finishedAt: null, results: [] },
  });

  await page.goto("/competitors");
  await expect(page.getByTestId("stop-scan")).toBeVisible();
  await page.getByTestId("stop-scan").click();
  await expect(page.getByTestId("stop-scan-dialog")).toBeVisible();
  await page.getByTestId("stop-scan-cancel").click();
  await expect(page.getByTestId("stop-scan-dialog")).toBeHidden();
  assertNoErrors(errors);
});
