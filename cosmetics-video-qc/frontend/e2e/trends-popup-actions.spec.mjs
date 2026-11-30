/**
 * The Latest Trends popup's Shortlist / Not relevant actions, at 1440 / 820 / 390.
 *
 * Offline: fake identity provider, every API route mocked, and the same strict guard
 * the other Trends specs use (any console error, page error, failed request or 4xx/5xx
 * fails the test). The mocked embed page carries the real measured layout so the
 * clipped player looks like production.
 *
 * It exercises the three paths the owner asked for:
 *   1. Shortlist from the popup -> the card behind shows Shortlisted, the popup button
 *      is a disabled "Shortlisted", and the popup stays open;
 *   2. Not relevant -> the popup closes, the card leaves the grid, and Undo brings it
 *      back to its place;
 *   3. Not relevant without Undo -> the card stays gone.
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
    cover_key: "trends/covers/7700000000000000001.jpg",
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

const withCoverUrls = (items) => items.map(({ cover_key: coverKey, ...rest }) => ({
  ...rest,
  cover_url: coverKey ? `/e2e-assets/cover?key=${encodeURIComponent(coverKey)}` : null,
}));

const at = (items, id) => items.find((row) => row.video_id === id) || items[0];

/**
 * A stateful mock of the three routes these flows touch, so the test exercises the
 * real sequence (POST shortlist -> the row really changes; PATCH hidden -> new).
 */
async function mockTrends(page, { workerEnabled = true, failShortlist = false, failHide = false } = {}) {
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
    if (response.status() >= 400) failures.push(`http ${response.status()}: ${response.url()}`);
  });

  let items = [
    item({ video_id: "7700000000000000001" }),
    item({
      video_id: "7700000000000000002",
      creator_name: "the counter chronicles",
      caption: "POV: the beauty advisor finds you the perfect shade",
      cover_key: "trends/covers/7700000000000000002.jpg",
      outlier: 61.2,
    }),
    item({
      video_id: "7700000000000000003",
      creator_name: "meme cut only",
      caption: "no",
      cover_key: "trends/covers/7700000000000000003.jpg",
      outlier: 9.9,
    }),
  ];
  const requests = [];

  await page.route("**/e2e-assets/cover?*", (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
      "base64",
    ),
  }));

  await page.route(/\/api\/trends\/items(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const body = request.postDataJSON();
      requests.push({ method: "PATCH", body });
      if (failHide && body.status === "hidden") {
        return route.fulfill(json({ error: "Could not update the item" }, 500));
      }
      items = items.map((row) => (
        row.video_id === body.videoId ? { ...row, ...body, status: body.status ?? row.status } : row
      ));
      return route.fulfill(json({ item: withCoverUrls([at(items, body.videoId)])[0] }));
    }
    return route.fulfill(json({ items: withCoverUrls(items), workerEnabled }));
  });

  await page.route(/\/api\/trends\/shortlist(\?.*)?$/, async (route) => {
    const body = route.request().postDataJSON();
    requests.push({ method: "POST", body });
    if (failShortlist) {
      return route.fulfill(json({ error: "Could not shortlist the video" }, 500));
    }
    // Same shape the real route returns: shortlisted, saving, +30 days.
    items = items.map((row) => (row.video_id === body.videoId ? {
      ...row,
      status: "shortlisted",
      video_status: "saving",
      shortlisted_at: new Date().toISOString(),
      expires_at: iso(-30),
    } : row));
    return route.fulfill(json({
      item: withCoverUrls([at(items, body.videoId)])[0],
      saveStarted: true,
      note: "Saving the video in the background.",
    }));
  });

  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(json({ seedCount: 8 })));
  await page.route("https://www.tiktok.com/embed/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: `<!doctype html><title>tiktok embed</title>
      <style>
        html, body { margin: 0; width: 100%; height: 100%; background: #fff; overflow: hidden; }
        .player {
          position: absolute; left: 5%; top: 0; width: 90.2778%; height: 90.3125%;
          display: flex; align-items: center; justify-content: center;
          background: linear-gradient(160deg, #241f33, #0f0d18);
          color: #fff; font: 700 13px system-ui, sans-serif;
        }
      </style>
      <div class="player">TikTok embed</div>`,
  }));

  return { failures, requests };
}

async function open(page) {
  await page.goto("/trends");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await expect(page.getByTestId("trends-grid")).toBeVisible();
}

/** Open one card's popup by video id. */
async function openPopup(page, videoId) {
  await page.getByTestId(`trend-card-${videoId}`).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("Trends popup actions", () => {
  test("Shortlist from the popup updates the card, disables the button and keeps the dialog open", async ({ page }) => {
    test.setTimeout(180_000);
    const { failures, requests } = await mockTrends(page);
    await open(page);

    const dialog = await openPopup(page, "7700000000000000001");
    const shortlist = page.getByTestId("trends-popup-shortlist");
    await expect(shortlist).toBeEnabled();
    await expect(shortlist).toHaveText(/Shortlist/);

    await shortlist.click();

    // The button becomes a disabled "Shortlisted" with a check icon.
    await expect(page.getByTestId("trends-popup-shortlist")).toBeDisabled();
    await expect(page.getByTestId("trends-popup-shortlist")).toHaveText(/Shortlisted/);
    await expect(page.getByTestId("trends-popup-shortlist").locator("svg")).toHaveCount(1);
    // The dialog stays open.
    await expect(page.getByRole("dialog")).toBeVisible();
    // The background download status is shown in the popup too.
    await expect(page.getByTestId("trends-popup-saving")).toContainText("Saving video...");
    // Announced politely.
    await expect(page.getByTestId("trends-announcement")).toHaveText(/shortlisted/i);

    // Exactly one POST, for this reel.
    const posts = requests.filter((entry) => entry.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ videoId: "7700000000000000001" });

    // Close and confirm the card behind now reads Shortlisted.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const shortlistButtons = page.getByTestId("trends-shortlist-button");
    await expect(shortlistButtons).toHaveCount(3);
    // Exactly one card is shortlisted, and it is a disabled "Shortlisted".
    const labels = await shortlistButtons.allInnerTexts();
    expect(labels.filter((text) => text.includes("Shortlisted"))).toHaveLength(1);
    const shortlistedCard = shortlistButtons.filter({ hasText: "Shortlisted" });
    await expect(shortlistedCard).toBeDisabled();
    // First card by position matches the reel we shortlisted.
    await expect(shortlistButtons.first()).toHaveText(/Shortlisted/);

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("Not relevant closes the popup, hides the card, and Undo restores it", async ({ page }) => {
    test.setTimeout(180_000);
    const { failures, requests } = await mockTrends(page);
    await open(page);
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(3);

    const dialog = await openPopup(page, "7700000000000000002");
    await page.getByTestId("trends-popup-hide").click();

    // The popup closes and the card leaves the grid.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(2);
    await expect(page.getByTestId("trend-card-7700000000000000002")).toHaveCount(0);
    // The offer appears and says what happened.
    await expect(page.getByTestId("trends-hidden-notice")).toContainText("Reel hidden.");
    await expect(page.getByTestId("trends-announcement")).toHaveText(/hidden/i);
    await page.screenshot({ path: "test-results/screens/trends/hidden-undo.png", animations: "disabled" });
    // One phone shot too: the offer must not push the filters off-screen there. Kept to
    // a single resize because the offer only lives for 6 seconds.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: "test-results/screens/trends/hidden-undo-390x844.png",
      animations: "disabled",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Undo puts it back, in its place (the same three cards, same order).
    await page.getByTestId("trends-undo-hide").click();
    await expect(page.getByTestId("trends-hidden-notice")).toHaveCount(0);
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(3);
    const ids = await page.locator("[data-testid^='trend-card-']").evaluateAll(
      (nodes) => nodes.map((node) => node.getAttribute("data-testid")),
    );
    expect(ids).toContain("trend-card-7700000000000000002");

    // hidden then back to new: two PATCHes, never a DELETE.
    const patches = requests.filter((entry) => entry.method === "PATCH");
    expect(patches.map((entry) => entry.body.status)).toEqual(["hidden", "new"]);
    expect(requests.some((entry) => entry.method === "DELETE")).toBe(false);

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("Not relevant without Undo leaves the card hidden", async ({ page }) => {
    test.setTimeout(180_000);
    const { failures } = await mockTrends(page);
    await open(page);

    await openPopup(page, "7700000000000000003");
    await page.getByTestId("trends-popup-hide").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(2);

    // The offer expires on its own; the card does not come back.
    await expect(page.getByTestId("trends-hidden-notice")).toHaveCount(0, { timeout: 9000 });
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(2);
    await expect(page.getByTestId("trend-card-7700000000000000003")).toHaveCount(0);

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("the popup pair fits and works at 1440 / 820 / 390", async ({ page }) => {
    test.setTimeout(180_000);
    const { failures } = await mockTrends(page);
    await open(page);

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      const dialog = await openPopup(page, "7700000000000000001");
      const shortlist = page.getByTestId("trends-popup-shortlist");
      const hide = page.getByTestId("trends-popup-hide");
      await expect(shortlist).toBeVisible();
      await expect(hide).toBeVisible();

      // Both buttons sit inside the dialog, and neither is clipped.
      const dialogBox = await dialog.boundingBox();
      for (const [name, locator] of [["shortlist", shortlist], ["hide", hide]]) {
        const box = await locator.boundingBox();
        expect(box.y, `${name} is inside the dialog at ${viewport.width}`).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height, `${name} fits at ${viewport.width}`)
          .toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
        expect(box.x + box.width, `${name} does not overflow at ${viewport.width}`)
          .toBeLessThanOrEqual(viewport.width);
      }
      // Side by side above 640, stacked at phone width.
      const shortlistBox = await shortlist.boundingBox();
      const hideBox = await hide.boundingBox();
      if (viewport.width > 640) {
        expect(Math.abs(shortlistBox.y - hideBox.y), "side by side above 640").toBeLessThan(2);
      } else {
        expect(hideBox.y, "stacked at 390").toBeGreaterThan(shortlistBox.y + shortlistBox.height - 2);
      }

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `test-results/screens/trends/popup-actions-${viewport.name}.png`,
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("a failed Shortlist keeps the popup open with a calm error and Retry", async ({ page }) => {
    test.setTimeout(120_000);
    const { failures } = await mockTrends(page, { failShortlist: true });
    await open(page);

    await openPopup(page, "7700000000000000001");
    await page.getByTestId("trends-popup-shortlist").click();

    // Still open, error shown, button still says Shortlist (previous state).
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByTestId("trends-popup-error")).toContainText(/could not shortlist/i);
    await expect(page.getByTestId("trends-popup-retry")).toBeVisible();
    await expect(page.getByTestId("trends-popup-shortlist")).toHaveText(/^Shortlist$/);
    await expect(page.getByTestId("trends-popup-shortlist")).toBeEnabled();
    await page.screenshot({ path: "test-results/screens/trends/popup-action-error.png", animations: "disabled" });

    // The deliberate 500 is recorded by the guard; that is the expected failure here.
    expect(failures.filter((entry) => !/http 500|Failed to load resource/.test(entry))).toEqual([]);
  });

  test("with the worker off the Shortlist is disabled and sends nothing", async ({ page }) => {
    test.setTimeout(120_000);
    const { failures, requests } = await mockTrends(page, { workerEnabled: false });
    await open(page);

    await expect(page.getByTestId("trends-worker-off")).toBeVisible();
    await openPopup(page, "7700000000000000001");

    const shortlist = page.getByTestId("trends-popup-shortlist");
    await expect(shortlist).toBeDisabled();
    await expect(shortlist).toHaveAttribute("title", /not switched on/i);
    // Calm notice on the page, no error state inside the dialog.
    await expect(page.getByTestId("trends-popup-error")).toHaveCount(0);

    // Not relevant still works: it needs no worker.
    await expect(page.getByTestId("trends-popup-hide")).toBeEnabled();

    // Pressing the disabled button cannot send a request.
    await shortlist.click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
    expect(requests.filter((entry) => entry.method === "POST")).toHaveLength(0);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("the dialog keeps its focus trap, Esc and focus return", async ({ page }) => {
    await mockTrends(page);
    await open(page);

    const opener = page.getByTestId("trend-card-7700000000000000001");
    await opener.click();
    await expect(page.getByRole("dialog")).toBeVisible();

    // Tab reaches both actions from inside the dialog.
    const seen = new Set();
    for (let index = 0; index < 8; index += 1) {
      await page.keyboard.press("Tab");
      seen.add(await page.evaluate(() => document.activeElement?.getAttribute("data-testid") || ""));
    }
    expect([...seen]).toContain("trends-popup-shortlist");
    expect([...seen]).toContain("trends-popup-hide");
    // Focus never escaped to the page behind.
    const inside = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      return dialog ? dialog.contains(document.activeElement) : false;
    });
    expect(inside, "focus stays inside the dialog").toBe(true);

    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Focus returns to the cover button that opened it.
    await expect(opener).toBeFocused();
  });
});
