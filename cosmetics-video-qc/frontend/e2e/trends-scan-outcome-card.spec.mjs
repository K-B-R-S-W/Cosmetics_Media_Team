import { test, expect } from "@playwright/test";

/**
 * The finished-scan outcome card: four tones, human copy, Details/Dismiss/Try again,
 * desktop action alignment and 390 px stacking. Every Trends endpoint is mocked.
 */

const RUNNING = {
  id: "run-1",
  status: "running",
  created_at: new Date(Date.now() - 10_000).toISOString(),
  started_at: new Date(Date.now() - 10_000).toISOString(),
};

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "390x844", width: 390, height: 844 },
];

const CASES = [
  {
    tone: "succeeded",
    run: {
      id: "run-ok",
      status: "succeeded",
      items_kept: 47,
      items_found: 52,
      started_at: "2026-12-03T10:00:00Z",
      finished_at: "2026-12-03T10:01:05Z",
    },
    title: "Scan complete",
    sentence: "47 new reels are in Latest Trends.",
  },
  {
    tone: "partial",
    run: {
      id: "run-partial",
      status: "succeeded",
      items_kept: 97,
      error_msg: "Collected 97 of 120 reels before the time limit",
    },
    title: "Partly finished",
    sentence: "The rest are picked up by the next scan.",
  },
  {
    tone: "failed",
    run: {
      id: "run-failed",
      status: "failed",
      error_msg:
        "Apify call stalled: actor=clockworks/tiktok-scraper phase=run-poll after 95s",
    },
    title: "Scan failed",
    sentence: "TikTok took too long to answer, so no reels were saved. Try again in a few minutes.",
  },
  {
    tone: "cancelled",
    run: {
      id: "run-cancelled",
      status: "cancelled",
      error_msg: "Cancelled by owner@example.com",
    },
    title: "Scan cancelled",
    sentence: "The scan was cancelled before it finished.",
  },
];

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

async function installMocks(page, state) {
  await page.route("**/api/trends/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const method = request.method();

    if (pathname.endsWith("/api/trends/items") && method === "GET") {
      return json(route, {
        items: [],
        workerEnabled: state.workerEnabled !== false,
      });
    }
    if (pathname.endsWith("/api/trends/scans/estimate")) {
      return json(route, { seedCount: state.seedCount ?? 8, isEstimate: true });
    }
    if (pathname.endsWith("/api/trends/scans") && method === "GET") {
      return json(route, {
        runs: state.runs,
        active: state.active,
        seedCount: state.seedCount ?? 8,
      });
    }
    return json(route, { error: `Unhandled mock: ${pathname}` }, 500);
  });
}

async function showOutcome(page, state, run) {
  state.active = { ...RUNNING };
  state.runs = [];
  await page.goto("/trends");
  await expect(page.getByTestId("trends-scan-banner")).toBeVisible({ timeout: 15000 });

  state.active = null;
  state.runs = [run];
  const outcome = page.getByTestId("trends-scan-outcome");
  await expect(outcome).toBeVisible({ timeout: 15000 });
  return outcome;
}

test("the four outcome tones use the card, the right role and human copy", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { active: null, runs: [], workerEnabled: true, seedCount: 8 };
  await installMocks(page, state);

  for (const entry of CASES) {
    const outcome = await showOutcome(page, state, entry.run);
    const expectedRole = entry.tone === "failed" ? "alert" : "status";

    await expect(outcome).toHaveAttribute("data-tone", entry.tone);
    await expect(outcome).toHaveAttribute("role", expectedRole);
    await expect(outcome.getByTestId("trends-scan-outcome-title")).toHaveText(entry.title);
    await expect(outcome.getByTestId("trends-scan-outcome-sentence")).toHaveText(entry.sentence);
    await expect(outcome.getByTestId("trends-scan-outcome-dismiss")).toBeVisible();
    await expect(outcome.locator(".tr-outcome-icon svg")).toBeVisible();

    const retry = outcome.getByTestId("trends-scan-outcome-retry");
    if (entry.tone === "failed" || entry.tone === "cancelled") {
      await expect(retry).toBeEnabled();
    } else {
      await expect(retry).toHaveCount(0);
    }
  }
});

test("Details reveals the raw text, Copy works, and Dismiss removes the card", async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedOutcome = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copiedOutcome = text;
        },
      },
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { active: null, runs: [], workerEnabled: true, seedCount: 8 };
  await installMocks(page, state);

  const outcome = await showOutcome(page, state, CASES[2].run);
  const rawText = CASES[2].run.error_msg;

  // The technical text is not the headline.
  await expect(outcome.getByTestId("trends-scan-outcome-sentence")).not.toContainText(rawText);
  await expect(outcome.getByTestId("trends-scan-outcome-raw")).toHaveCount(0);

  await outcome.getByTestId("trends-scan-outcome-details").click();
  const raw = outcome.getByTestId("trends-scan-outcome-raw");
  await expect(raw).toBeVisible();
  await expect(raw).toContainText("phase=run-poll");
  await expect(outcome.getByTestId("trends-scan-outcome-details")).toHaveAttribute("aria-expanded", "true");

  await outcome.getByTestId("trends-scan-outcome-copy").click();
  await expect(outcome.getByTestId("trends-scan-outcome-copy")).toContainText("Copied");
  await expect.poll(() => page.evaluate(() => window.__copiedOutcome)).toBe(rawText);

  await outcome.getByTestId("trends-scan-outcome-dismiss").click();
  await expect(page.getByTestId("trends-scan-outcome")).toHaveCount(0);
});

test("Try again opens the existing scan confirmation and respects scanDisabled", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { active: null, runs: [], workerEnabled: true, seedCount: 8 };
  await installMocks(page, state);

  let outcome = await showOutcome(page, state, CASES[2].run);
  await outcome.getByTestId("trends-scan-outcome-retry").click();
  await expect(page.getByTestId("trends-confirm-scan")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();

  // A deployment with the worker off cannot retry.
  state.workerEnabled = false;
  outcome = await showOutcome(page, state, CASES[2].run);
  await expect(page.getByTestId("trends-worker-off")).toBeVisible();
  await expect(outcome.getByTestId("trends-scan-outcome-retry")).toBeDisabled();
});

test("the title and actions share a row at 1440 and stack at 390 with no overflow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { active: null, runs: [], workerEnabled: true, seedCount: 8 };
  await installMocks(page, state);
  const outcome = await showOutcome(page, state, CASES[2].run);

  const desktop = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="trends-scan-outcome"]');
    const title = document.querySelector('[data-testid="trends-scan-outcome-title"]');
    const actions = card.querySelector(".tr-outcome-actions");
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width };
    };
    return { card: box(card), title: box(title), actions: box(actions) };
  });
  const overlap = Math.min(desktop.title.bottom, desktop.actions.bottom)
    - Math.max(desktop.title.top, desktop.actions.top);
  expect(overlap, "title and actions must share a vertical row at 1440").toBeGreaterThan(0);
  expect(desktop.actions.left).toBeGreaterThan(desktop.title.left);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(outcome).toBeVisible();
  const mobile = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="trends-scan-outcome"]');
    const copy = card.querySelector(".tr-outcome-copy");
    const actions = card.querySelector(".tr-outcome-actions");
    const buttons = [...actions.querySelectorAll("button")];
    const box = (node) => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width };
    };
    return {
      card: box(card),
      copy: box(copy),
      actions: box(actions),
      buttons: buttons.map(box),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(mobile.actions.top).toBeGreaterThanOrEqual(mobile.copy.bottom - 1);
  expect(mobile.overflow).toBeLessThanOrEqual(1);
  for (const button of mobile.buttons) {
    expect(button.width, "each mobile action is full width").toBeGreaterThan(mobile.card.width - 50);
    expect(button.bottom - button.top).toBeGreaterThanOrEqual(40);
  }
});

test("all four tones are captured at 1440 / 1024 / 390", async ({ page }) => {
  const state = { active: null, runs: [], workerEnabled: true, seedCount: 8 };
  await installMocks(page, state);

  for (const entry of CASES) {
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const outcome = await showOutcome(page, state, entry.run);
      await expect(outcome).toHaveAttribute("data-tone", entry.tone);
      await page.screenshot({
        path: `test-results/screens/trends/outcome-${entry.tone}-${viewport.name}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
  }
});

test("the no-sources notice uses the shared PageNotice treatment", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const state = { active: null, runs: [], workerEnabled: true, seedCount: 0 };
  await installMocks(page, state);
  await page.goto("/trends");

  const notice = page.getByTestId("trends-no-sources");
  await expect(notice).toBeVisible({ timeout: 15000 });
  await expect(notice).toHaveClass(/tr-page-notice/);
  await expect(notice.locator("svg")).toBeVisible();
});
