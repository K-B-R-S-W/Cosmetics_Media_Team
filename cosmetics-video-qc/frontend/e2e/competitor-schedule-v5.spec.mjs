/**
 * V5 H1 — the Schedule control reads and writes the real settings row, shows
 * manual-only vs next-scan copy, and keeps the manual Scan Trends Now button.
 * All APIs are mocked; no Supabase, Apify or Fly call is made.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shotAtAllViewports } from "./support/shots.mjs";
import { scheduleStatus } from "../src/lib/competitorSchedule.js";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

test("schedule dialog sets a weekday, organic and ads, then keeps manual mode honest", async ({ page }) => {
  const errors = watchErrors(page);
  const saved = [];
  const initial = scheduleStatus(null);
  await installApiMocks(page);

  await page.route(/\/api\/competitors(\?.*)?$/, (route) => route.fulfill(json({
    ...POSTS_RESPONSE,
    schedule: initial,
  })));
  await page.route(/\/api\/competitors\/schedule(\?.*)?$/, (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill(json({ schedule: initial, saved: false }));
    }
    const body = JSON.parse(route.request().postData() || "{}");
    saved.push(body);
    const now = Date.parse("2026-11-15T03:00:00Z");
    const schedule = scheduleStatus({
      enabled: body.enabled === true,
      weekday: body.weekday,
      scan_organic: body.scanOrganic !== false,
      scan_ads: body.scanAds === true,
      days: body.days || 7,
      last_enqueued_at: body.enabled === true ? new Date(now).toISOString() : null,
      last_ads_enqueued_at: body.enabled === true ? new Date(now).toISOString() : null,
    });
    return route.fulfill(json({ success: true, schedule, saved: true }));
  });

  await page.goto("/competitors");
  await expect(page.getByRole("heading", { name: /Competitor Intelligence/i })).toBeVisible();
  await expect(page.getByTestId("schedule-status-text")).toContainText("Manual only");
  await expect(page.getByTestId("scan-trends-now")).toBeVisible();

  await page.getByTestId("schedule-control").click();
  await expect(page.getByTestId("schedule-dialog")).toBeVisible();
  await expect(page.getByTestId("schedule-status")).toContainText("Manual only");
  await expect(page.getByTestId("schedule-ads")).toBeVisible();
  await expect(page.getByText("Adds Apify ad-library cost")).toBeVisible();

  await page.getByTestId("schedule-enabled").check();
  await page.getByTestId("schedule-weekday").selectOption("1");
  await page.getByTestId("schedule-ads").check();
  // RUN 11 / F-18: the copy names the real local time of the Vercel cron entry.
  await expect(page.getByTestId("schedule-status")).toContainText("Next scan: Monday at 01:30 (Sri Lanka time)");

  await shotAtAllViewports(page, "v5-h1", "schedule-dialog");

  await page.getByTestId("schedule-save").click();
  await expect(page.getByTestId("schedule-dialog")).toBeHidden();
  await expect(page.getByTestId("schedule-status-text")).toContainText("Next scan: Monday");
  await expect(page.getByTestId("schedule-status-text")).toContainText("Last queued:");
  assertNoErrors(errors);

  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ enabled: true, weekday: 1, scanOrganic: true, scanAds: true, days: 7 });
  // Saving with enabled=true stamps both slots, so the same day cannot fire.
  const settings = scheduleStatus({
    enabled: true,
    weekday: 1,
    scan_organic: true,
    scan_ads: true,
    last_enqueued_at: new Date(Date.parse("2026-11-15T03:00:00Z")).toISOString(),
    last_ads_enqueued_at: new Date(Date.parse("2026-11-15T03:00:00Z")).toISOString(),
  });
  expect(settings.lastQueuedText).toContain("Last queued:");

  // Turning it off returns to manual-only without hiding Scan Trends Now.
  await page.getByTestId("schedule-control").click();
  await page.getByTestId("schedule-enabled").uncheck();
  await page.getByTestId("schedule-save").click();
  await expect(page.getByTestId("schedule-status-text")).toContainText("Manual only");
  await expect(page.getByTestId("scan-trends-now")).toBeEnabled();
});
