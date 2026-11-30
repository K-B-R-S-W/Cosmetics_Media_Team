/**
 * Trends UI pass: 1440 / 820 / 390.
 *
 * Runs on the fake-Supabase identity provider with every API route mocked, so it
 * touches no live Supabase, S3, or Apify. It captures a screenshot for each state
 * at each width (test-results/screens/trends), and fails on any console error,
 * page error, failed request, or 4xx/5xx response that the page did not expect.
 *
 * Real-data screenshots are produced separately by e2e/trends-real-data.spec.mjs.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "820x1180", width: 820, height: 1180 },
  { name: "390x844", width: 390, height: 844 },
];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const DAY = 86_400_000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

function item(overrides = {}) {
  return {
    video_id: "7700000000000000001",
    link: "https://www.tiktok.com/@creator/video/7700000000000000001",
    creator_name: "beauty by sam",
    creator_followers: 4200,
    views: 512345,
    likes: 41234,
    comments: 220,
    shares: 8123,
    saves: 900,
    length_sec: 18.4,
    posted_at: iso(2),
    caption: "when the client says \"just a little glow\" and you deliver the whole counter",
    language: "en",
    country: "US",
    is_ad: false,
    cover_url: "**/e2e-assets/trends-cover-1.png",
    found_by: ["beauty advisor skit"],
    outlier: 122.0,
    share_rate: 0.0159,
    status: "new",
    note: null,
    format_tag: null,
    video_status: "none",
    video_key: null,
    shortlisted_at: null,
    last_played_at: null,
    expires_at: null,
    first_seen_at: iso(3),
    last_seen_at: iso(0),
    ...overrides,
  };
}

function shortlisted(overrides = {}) {
  return item({
    video_id: "7700000000000000009",
    creator_name: "counter girl",
    caption: "POV: the beauty advisor finds you the perfect shade",
    status: "shortlisted",
    video_status: "saved",
    video_key: "trends/videos/7700000000000000009.mp4",
    shortlisted_at: iso(4),
    expires_at: iso(-26),
    note: "our counter, two clients, one punchline",
    format_tag: "store_skit",
    cover_url: "**/e2e-assets/trends-cover-2.png",
    ...overrides,
  });
}

function seeds() {
  return {
    seeds: [
      "beauty advisor skit",
      "makeup counter skit",
      "retail worker skit beauty",
      "funnyretail",
      "retailtiktok beauty",
      "memecut skincare",
      "skincare meme",
      "cosmetics shop funny",
    ].map((term, index) => ({
      id: index + 1,
      term,
      kind: "search",
      is_active: true,
      counts: { found: index + 2, hidden: index % 2, shortlisted: index % 3 },
    })),
  };
}

/**
 * Installs the Trends route mocks and a strict request guard.
 *
 * The guard is the "failing fixture" CLAUDE.md asks for: any request the page
 * makes that is not one of the mocked routes, or any 4xx/5xx it returns, fails
 * the test with the URL named.
 */
async function mockTrends(page, { items, workerEnabled = true, failPlay = false } = {}) {
  await installApiMocks(page);

  const failures = [];
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => failures.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    if (request.url().startsWith("data:")) return;
    failures.push(`requestfailed: ${request.url()} (${request.failure()?.errorText})`);
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 400) failures.push(`http ${status}: ${response.url()}`);
  });

  await page.route("**/e2e-assets/trends-cover-*.png", (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
      "base64",
    ),
  }));

  await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(
    json({ items, workerEnabled }),
  ));
  await page.route(/\/api\/trends\/seeds(\?.*)?$/, (route) => route.fulfill(json(seeds())));
  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(json({
    seedCount: 8,
    resultsPerSeed: 15,
    resultsCap: 120,
    requestedResults: 120,
    costPerResultUsd: 0.006,
    estimatedCostUsd: 0.72,
    isEstimate: true,
  })));
  await page.route(/\/api\/trends\/scans(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill(json({ run: { id: "run-1", status: "queued" }, estimate: 0.72, isEstimate: true }, 201));
    }
    return route.fulfill(json({ runs: [], active: null, seedCount: 8 }));
  });
  await page.route(/\/api\/trends\/shortlist(\?.*)?$/, (route) => route.fulfill(
    json({ item: shortlisted(), saveStarted: true, note: "Saving the video in the background." }),
  ));
  await page.route(/\/api\/trends\/video\/retry(\?.*)?$/, (route) => route.fulfill(
    json({ item: shortlisted(), saveStarted: true, note: "Downloading the video again in the background." }),
  ));
  await page.route(/\/api\/trends\/play(\?.*)?$/, (route) => (
    failPlay
      ? route.fulfill(json({ error: "The saved video has expired", videoStatus: "expired" }, 409))
      : route.fulfill(json({ url: "https://storage.invalid/trends/videos/x.mp4", videoStatus: "saved" }))
  ));
  // The TikTok embed never loads in the test browser; answer it so the iframe
  // cannot produce a failed request that is really TikTok's server.
  await page.route("https://www.tiktok.com/embed/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><title>tiktok embed</title><p>embed</p>",
  }));

  return failures;
}

async function open(page, path = "/trends") {
  await page.goto(path);
  // The Next dev tools badge (a <nextjs-portal> circle) is dev-only and sits over
  // the bottom-left card action. It does not exist in a production build; hide it
  // for these screenshots rather than change app config.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await expect(page.getByTestId("trends-scan-button")).toBeVisible();
}

/**
 * Scroll the page content into view before a screenshot.
 *
 * At <=900px the app shell puts the full-width sidebar ABOVE the page, so a
 * viewport shot from the top shows only navigation. Every capture calls this so
 * the image shows the Trends surface itself.
 */
async function showContent(page) {
  await page.evaluate(() => {
    const heading = document.querySelector(".tr-shell");
    if (heading) heading.scrollIntoView({ block: "start" });
    else window.scrollTo(0, 0);
  });
  await page.waitForTimeout(120);
}

test.describe("Trends UI", () => {
  test("latest grid, filters, modal and shortlist at every width", async ({ page }) => {
    test.setTimeout(180_000);
    const failures = await mockTrends(page, {
      items: [
        item({ video_id: "7700000000000000001" }),
        item({
          video_id: "7700000000000000002",
          creator_name: "the counter chronicles",
          outliers: 1,
          outlier: 61.2,
          share_rate: 0.031,
          language: "si",
          posted_at: iso(1),
          views: 98765,
          cover_url: "**/e2e-assets/trends-cover-2.png",
        }),
        item({
          video_id: "7700000000000000003",
          creator_name: "meme cut only",
          caption: "no",
          posted_at: iso(25),
          views: 7654,
          outlier: 9.9,
          share_rate: 0.004,
        }),
      ],
    });

    await open(page);
    await expect(page.getByTestId("trends-grid")).toBeVisible();
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(3);

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await showContent(page);
      await page.screenshot({
        path: `test-results/screens/trends/latest-${viewport.name}.png`,
        fullPage: false,
        animations: "disabled",
      });

      // The grid never causes horizontal page overflow at any width.
      const overflow = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        view: window.innerWidth,
      }));
      expect(overflow.doc, `document overflow at ${viewport.width}`).toBeLessThanOrEqual(overflow.view + 1);
    }

    // Language filter narrows the grid to the Sinhala item.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("trends-language").selectOption("si");
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(1);
    await page.screenshot({ path: "test-results/screens/trends/filter-sinhala.png", animations: "disabled" });
    await page.getByTestId("trends-language").selectOption("all");

    // The age filter offers 7/14/30 and defaults to 30.
    const age = page.getByTestId("trends-max-age");
    await expect(age).toHaveValue("30");
    await expect(age.locator("option")).toHaveCount(3);

    // A card opens the popup with the TikTok embed and a fallback link.
    await page.locator("[data-testid^='trend-card-']").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("trends-embed")).toHaveAttribute(
      "src",
      /https:\/\/www\.tiktok\.com\/embed\/v2\/7700000000000000001$/,
    );
    await page.screenshot({ path: "test-results/screens/trends/popup-1440x900.png", animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Shortlist tab.
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("trends-empty")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/trends/shortlist-empty.png", animations: "disabled" });

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("shortlist row: saved, note, format, play and expired retry", async ({ page }) => {
    test.setTimeout(180_000);
    const failures = await mockTrends(page, { items: [shortlisted()] });
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("shortlist-7700000000000000009")).toBeVisible();

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await showContent(page);
      await page.screenshot({
        path: `test-results/screens/trends/shortlist-${viewport.name}.png`,
        fullPage: false,
        animations: "disabled",
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
      ).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId("shortlist-video-status")).toContainText("Video saved");
    await expect(page.getByTestId("shortlist-note")).toHaveValue("our counter, two clients, one punchline");
    await expect(page.getByTestId("shortlist-format")).toHaveValue("store_skit");

    await page.getByRole("button", { name: /Play saved/ }).click();
    await expect(page.locator("video")).toBeVisible();

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("expired video keeps its row and offers Re-download and Open on TikTok", async ({ page }) => {
    const failures = await mockTrends(page, {
      items: [shortlisted({ video_status: "expired", video_key: null })],
      failPlay: true,
    });
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();

    await expect(page.getByTestId("shortlist-video-status")).toContainText("Video expired");
    await expect(page.getByTestId("trends-retry-button")).toBeVisible();
    await expect(page.getByRole("link", { name: /Open on TikTok/ })).toBeVisible();

    await page.screenshot({ path: "test-results/screens/trends/shortlist-expired.png", animations: "disabled" });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("scan confirm dialog states the estimate and is clearly an estimate", async ({ page }) => {
    const failures = await mockTrends(page, { items: [item()] });
    await open(page);
    await page.getByTestId("trends-scan-button").click();
    const dialog = page.getByRole("dialog", { name: /Confirm Trends scan/ });
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("trends-estimate")).toContainText("$0.720");
    await expect(page.getByTestId("trends-estimate")).toContainText("estimate only");
    await page.screenshot({ path: "test-results/screens/trends/scan-confirm.png", animations: "disabled" });
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("worker off: scan, shortlist and retry are disabled with a calm message", async ({ page }) => {
    const failures = await mockTrends(page, {
      items: [item(), shortlisted({ video_status: "expired", video_key: null })],
      workerEnabled: false,
    });
    await open(page);

    // Calm notice, not an error.
    await expect(page.getByTestId("trends-worker-off")).toBeVisible();
    await expect(page.getByTestId("trends-worker-off")).toContainText(/not switched on/i);
    await expect(page.getByTestId("trends-error")).toHaveCount(0);
    await expect(page.getByTestId("trends-scan-button")).toBeDisabled();
    await expect(page.getByTestId("trends-shortlist-button").first()).toBeDisabled();

    await page.screenshot({ path: "test-results/screens/trends/worker-off-1440x900.png", animations: "disabled" });

    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("trends-retry-button")).toBeDisabled();

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await showContent(page);
      await page.screenshot({
        path: `test-results/screens/trends/worker-off-${viewport.name}.png`,
        fullPage: false,
        animations: "disabled",
      });
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("empty and error states have an explicit message and a retry", async ({ page }) => {
    // Empty state.
    await mockTrends(page, { items: [] });
    await open(page);
    await expect(page.getByTestId("trends-empty")).toContainText("No trends match");

    // Error state: the items route fails, and the page offers Retry.
    await page.unroute(/\/api\/trends\/items(\?.*)?$/);
    await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(json({ error: "boom" }, 500)));
    let failures = [];
    page.on("response", (response) => {
      if (response.url().includes("/api/trends/items")) failures.push(response.status());
    });
    await page.getByRole("button", { name: /Refresh/ }).click();
    await expect(page.getByTestId("trends-error")).toBeVisible();
    await expect(page.getByRole("button", { name: /Retry/ })).toBeVisible();
    await page.screenshot({ path: "test-results/screens/trends/error-state.png", animations: "disabled" });
    // The 500 is deliberate here, so the guard records it and we assert on it.
    expect(failures).toContain(500);
  });
});
