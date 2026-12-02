/**
 * STEP A3 + A4 + A5 - the emoji fix, the live popup's TikTok button, and the
 * saved-video popup at parity with it.
 *
 * Offline: fake identity provider, every API route mocked, the same strict guard the
 * other Trends specs use. The mocked rows carry LITERAL \uXXXX escapes, exactly as
 * the production rows do, so the test proves the DECODER works on stored data - there
 * is no database backfill.
 *
 * Both popups are checked at 1440 / 1024 / 390 for: no underline on the button, at
 * least 40px tall, full width under the chips, no horizontal overflow.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import { installApiMocks } from "./support/mockApi.mjs";

/**
 * The real, decodable MP4 the Trends UI spec insets for its playback test, read from
 * that file rather than copied here: one binary, one source of truth.
 */
const REAL_MP4 = (() => {
  const source = fs.readFileSync(new URL("./trends-ui.spec.mjs", import.meta.url), "utf8");
  const match = source.match(/const VIDEO_BYTES\s*=\s*Buffer\.from\(\s*"([^"]+)"/);
  if (!match) throw new Error("Could not read VIDEO_BYTES from e2e/trends-ui.spec.mjs");
  return Buffer.from(match[1], "base64");
})();

const WIDTHS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "390x844", width: 390, height: 844 },
];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const DAY = 86_400_000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

/** The exact strings the owner reported, stored the way production stored them. */
const ESCAPED_CAPTION = "\\ud83d\\udd25 QUALITY YOU CAN FEEL";
const ESCAPED_CREATOR = "\\ud83d\\ude0d beauty sam";
const DECODED_CAPTION = "\u{1F525} QUALITY YOU CAN FEEL";
const DECODED_CREATOR = "\u{1F60D} beauty sam";

function item(overrides = {}) {
  return {
    video_id: "7700000000000000001",
    link: "https://www.tiktok.com/@creator/video/7700000000000000001",
    creator_name: ESCAPED_CREATOR,
    creator_followers: 4200,
    views: 512345,
    likes: 41234,
    comments: 220,
    shares: 8123,
    saves: 900,
    length_sec: 18.4,
    posted_at: iso(2),
    caption: ESCAPED_CAPTION,
    language: "en",
    country: "US",
    is_ad: false,
    cover_key: "trends/covers/7700000000000000001.jpg",
    found_by: ["beauty advisor skit"],
    outlier: 122,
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

async function mockTrends(page, { items: initial } = {}) {
  await installApiMocks(page);
  const failures = [];
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => failures.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    if (request.url().startsWith("data:")) return;
    failures.push(`requestfailed: ${request.url()}`);
  });

  let items = initial || [
    item(),
    item({
      video_id: "7700000000000000002",
      // The Shortlist copy: a saved video, so TrendPlayer opens on it.
      status: "shortlisted",
      video_status: "saved",
      video_key: "trends/videos/7700000000000000002.mp4",
      shortlisted_at: iso(1),
      expires_at: iso(-29),
      caption: "\\ud83d\\udd25 QUALITY YOU CAN FEEL",
      creator_name: ESCAPED_CREATOR,
    }),
  ];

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
      items = items.map((row) => (
        row.video_id === body.videoId ? { ...row, ...body, status: body.status ?? row.status } : row
      ));
      return route.fulfill(json({ item: withCoverUrls([at(items, body.videoId)])[0] }));
    }
    return route.fulfill(json({ items: withCoverUrls(items), workerEnabled: true }));
  });

  // A REAL, decodable MP4 served from the app's own origin, so <video> does not emit
  // a failed request (this spec's strict guard fails on one). The bytes are READ from
  // the existing Trends UI spec rather than duplicated, so the two cannot drift and
  // no large binary is copied around.
  await page.route("**/e2e-assets/saved-video.mp4", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: REAL_MP4,
  }));
  await page.route(/\/api\/trends\/play$/, (route) => route.fulfill(
    json({ url: "/e2e-assets/saved-video.mp4", videoStatus: "saved" }),
  ));

  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(json({ seedCount: 8 })));
  await page.route("https://www.tiktok.com/embed/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: `<!doctype html><title>tiktok embed</title>
      <style>
        html, body { margin: 0; width: 100%; height: 100%; background: #fff; overflow: hidden; }
        .player {
          position: absolute; left: 5%; top: 0; width: 90.2778%; height: 90.3125%;
          background: linear-gradient(160deg, #241f33, #0f0d18);
        }
      </style>
      <div class="player"></div>`,
  }));

  return { failures, getItems: () => items };
}

async function open(page) {
  await page.goto("/trends");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await expect(page.getByTestId("trends-grid")).toBeVisible();
}

/** The computed style facts the button must satisfy, read from the live DOM. */
async function buttonFacts(locator) {
  return locator.evaluate((node) => {
    const style = window.getComputedStyle(node);
    const box = node.getBoundingClientRect();
    return {
      textDecorationLine: style.textDecorationLine,
      minHeight: style.minHeight,
      height: box.height,
      width: box.width,
      parentWidth: node.parentElement.getBoundingClientRect().width,
    };
  });
}

test.describe("Trends emoji decoding and the popup TikTok button", () => {
  test("A3: a stored escaped caption and creator render decoded", async ({ page }) => {
    test.setTimeout(120_000);
    const { failures } = await mockTrends(page);
    await open(page);

    // The grid card shows the real emoji, not the escape text.
    const card = page.getByTestId("trend-card-7700000000000000001");
    await expect(card).toBeVisible();
    const cardText = await page.getByTestId("trends-grid").innerText();
    expect(cardText).toContain(DECODED_CAPTION);
    expect(cardText).toContain(DECODED_CREATOR);
    // The literal escape text must be gone everywhere on the page.
    expect(cardText).not.toContain("\\ud83d");
    expect(cardText).not.toContain("\\udd25");

    // The live popup decodes it too, including its accessible name.
    await card.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-label", DECODED_CAPTION);
    await expect(dialog.locator("p.tr-caption")).toContainText(DECODED_CAPTION);

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("A4: Open on TikTok is a full-width, underline-free button with no gap", async ({ page }) => {
    test.setTimeout(180_000);
    const { failures } = await mockTrends(page);
    await open(page);

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      await page.getByTestId("trend-card-7700000000000000001").click();
      await expect(page.getByRole("dialog")).toBeVisible();

      const link = page.getByTestId("trends-popup-open-tiktok");
      await expect(link).toBeVisible();
      await expect(link).toHaveText(/Open on TikTok/);

      const facts = await buttonFacts(link);
      // No underline, in any state.
      expect(facts.textDecorationLine, `underline at ${viewport.name}`).not.toContain("underline");
      // At least 40px tall.
      expect(facts.height, `too short at ${viewport.name}`).toBeGreaterThanOrEqual(40);
      // Full width under the chips.
      expect(facts.width, `not full width at ${viewport.name}`)
        .toBeGreaterThanOrEqual(facts.parentWidth - 2);

      // Nothing spills past the viewport.
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);

      await page.screenshot({
        path: `test-results/screens/trends/live-popup-tiktok-${viewport.name}.png`,
        animations: "disabled",
      });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("A5: the saved-video popup is at parity and its button has no gap above it", async ({ page }) => {
    test.setTimeout(180_000);
    const { failures } = await mockTrends(page);
    await open(page);

    // The Shortlist tab holds the saved copy. Its COVER opens the live embed dialog;
    // "Play saved" is the control that opens TrendPlayer (the saved-copy popup) under
    // test here.
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    const play = page.getByTestId("shortlist-play");
    await expect(play).toBeVisible();
    await play.click();
    await expect(page.getByRole("dialog")).toBeVisible();

    // The same chips as the live popup: reach, views, likes, share rate.
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("views");
    await expect(dialog).toContainText("likes");
    await expect(dialog).toContainText("share rate");
    await expect(dialog.getByTestId("trend-reach-chip")).toBeVisible();

    // The same two decisions, under the chips.
    await expect(page.getByTestId("trends-player-unshortlist")).toBeVisible();
    await expect(page.getByTestId("trends-player-hide")).toBeVisible();

    // The same enhanced button, and it is DIRECTLY under the chips row: no
    // margin-top:auto pin leaving an empty gap.
    const chips = dialog.locator(".tr-chip-row");
    const link = page.getByTestId("trends-player-open-tiktok");
    await expect(link).toBeVisible();
    const chipsBox = await chips.boundingBox();
    const actionsBox = await dialog.locator(".tr-popup-actions").boundingBox();
    const linkBox = await link.boundingBox();
    expect(linkBox.y, "the button follows the actions").toBeGreaterThan(actionsBox.y);
    expect(linkBox.y - (actionsBox.y + actionsBox.height), "no empty gap above the button")
      .toBeLessThan(120);
    expect(chipsBox.height).toBeGreaterThan(0);

    const facts = await buttonFacts(link);
    expect(facts.textDecorationLine).not.toContain("underline");
    expect(facts.height).toBeGreaterThanOrEqual(40);

    await page.screenshot({ path: "test-results/screens/trends/saved-popup-1440x900.png", animations: "disabled" });

    // And the three widths still hold.
    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await expect(page.getByTestId("trends-player-open-tiktok")).toBeVisible();
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(overflow.scrollWidth, `overflow at ${viewport.name}`)
        .toBeLessThanOrEqual(overflow.clientWidth + 1);
      await page.screenshot({
        path: `test-results/screens/trends/saved-popup-${viewport.name}.png`,
        animations: "disabled",
      });
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });
});
