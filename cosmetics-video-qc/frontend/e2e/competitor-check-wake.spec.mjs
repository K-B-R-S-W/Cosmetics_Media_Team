import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { CHECK_RESPONSE } from "./support/fixtures.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

async function openCheckDialog(page) {
  await installApiMocks(page);
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /^Check progress/i }).click();
  await expect(page.getByRole("heading", { name: /Run a progress check/i })).toBeVisible();
}

test.describe("the check dialog follows the worker", () => {
  test("queued -> running -> completed and the dialog never hangs on queued", async ({ page }) => {
    const errors = watchErrors(page);
    let polls = 0;
    await openCheckDialog(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") return route.fulfill(json(CHECK_RESPONSE));
      return route.fulfill(json({
        runId: "run-e2e", status: "queued", competitorCount: 2, adsPerCompetitor: 2,
        wake: { started: true, provider: "fly", reason: null },
      }));
    });
    await page.route("**/api/competitors/check/run-e2e", (route) => {
      polls += 1;
      const status = polls <= 1 ? "queued" : polls === 2 ? "running" : "completed";
      return route.fulfill(json({
        run: {
          id: "run-e2e", status, started_at: "2026-11-19T00:00:00.000Z",
          cost_usd: status === "completed" ? 0.01 : null, per_competitor_results: [],
        },
        reportId: null,
      }));
    });

    await page.getByRole("button", { name: /^Start check/i }).click();
    await expect(page.getByTestId("check-run-status")).toContainText("Starting the worker\u2026");
    await expect(page.getByTestId("check-run-status")).toContainText("Running the check\u2026", { timeout: 10_000 });
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });
    await expect(page.getByText(/Completed .*cost/i)).toBeVisible();
    assertNoErrors(errors.filter((message) => !/status of (404|503)/i.test(message)));
  });

  test("a terminal failed run also closes the dialog", async ({ page }) => {
    const errors = watchErrors(page);
    await openCheckDialog(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") return route.fulfill(json(CHECK_RESPONSE));
      return route.fulfill(json({
        runId: "run-e2e", status: "queued", competitorCount: 2, adsPerCompetitor: 2,
        wake: { started: true, provider: "fly", reason: null },
      }));
    });
    await page.route("**/api/competitors/check/run-e2e", (route) => route.fulfill(json({
      run: { id: "run-e2e", status: "failed", error_message: "boom", per_competitor_results: [] },
      reportId: null,
    })));

    await page.getByRole("button", { name: /^Start check/i }).click();
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });
    assertNoErrors(errors.filter((message) => !/status of (404|503)/i.test(message)));
  });

  test("a wake failure is shown plainly and Run anyway retries with force after the estimate", async ({ page }) => {
    const errors = watchErrors(page);
    const posts = [];
    await openCheckDialog(page);
    await page.route("**/api/competitors/check", (route) => {
      if (route.request().method() === "GET") return route.fulfill(json(CHECK_RESPONSE));
      const body = route.request().postDataJSON();
      posts.push(body);
      if (posts.length === 1) {
        return route.fulfill(json({
          error: "The check could not start because the worker is unavailable. Please try again in a minute.",
          runId: "run-wake-fail", status: "failed", wakeFailed: true,
        }, 503));
      }
      return route.fulfill(json({
        runId: "run-e2e", status: "queued", competitorCount: 2, adsPerCompetitor: 2,
        wake: { started: true, provider: "fly", reason: null },
      }));
    });
    await page.route("**/api/competitors/check/run-e2e", (route) => route.fulfill(json({
      run: { id: "run-e2e", status: "completed", cost_usd: 0.01, per_competitor_results: [] },
      reportId: null,
    })));

    await page.getByRole("button", { name: /^Start check/i }).click();
    await expect(page.getByRole("dialog").getByText(/worker is unavailable/i)).toBeVisible();
    await expect(page.getByRole("dialog").getByText(/Estimated ads cost/i)).toBeVisible();
    await expect(page.getByTestId("check-run-anyway")).toBeVisible();
    await page.getByTestId("check-run-anyway").click();
    await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });
    await expect(page.getByText(/Completed .*cost/i)).toBeVisible();

    expect(posts).toHaveLength(2);
    expect(posts[0].force).toBe(false);
    expect(posts[1].force).toBe(true);
    assertNoErrors(errors.filter((message) => !/status of (404|503)/i.test(message)));
  });
});
