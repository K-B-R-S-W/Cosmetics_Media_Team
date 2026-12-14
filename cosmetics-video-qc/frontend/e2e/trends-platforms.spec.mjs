/**
 * Trends v2 UI pass: platform tabs, badges, categories, region, low relevance, the
 * YouTube popup and the Shortlist platform filter, at 1440 / 820 / 390.
 *
 * Every API route is mocked (no live Supabase, S3, Apify or YouTube call). Any
 * console error, page error, failed request or 4xx/5xx fails the test. Screenshots
 * go to test-results/screens/trends-platforms.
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

const CATEGORIES = [
  { slug: "skincare", label: "Skincare", include_keywords: ["skincare"], exclude_keywords: [], is_active: true, sort_order: 10 },
  { slug: "skits", label: "Skits", include_keywords: ["skit"], exclude_keywords: [], is_active: true, sort_order: 20 },
  { slug: "sri-lanka", label: "Sri Lanka", include_keywords: ["lanka"], exclude_keywords: [], is_active: true, sort_order: 90 },
];

function row(overrides = {}) {
  return {
    video_id: "7700000000000000001",
    platform: "tiktok",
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
    caption: "when the client says just a little glow and you deliver the whole counter",
    language: "en",
    country: "US",
    is_ad: false,
    cover_key: "trends/covers/a.jpg",
    found_by: ["beauty advisor skit"],
    outlier: 122.0,
    share_rate: 0.0159,
    status: "new",
    note: null,
    format_tag: null,
    video_status: "none",
    video_key: null,
    category: "skits",
    relevance_score: 0.8,
    region_tag: "global",
    velocity_views: null,
    trend_score: 0.5,
    first_seen_at: iso(3),
    last_seen_at: iso(0),
    ...overrides,
  };
}

const ITEMS = [
  row(),
  row({ video_id: "7700000000000000002", creator_name: "lanka glow", caption: "sri lanka skincare routine under 1000 rupees", category: "sri-lanka", region_tag: "lk", country: "LK", velocity_views: 24000, trend_score: 0.7 }),
  row({ video_id: "7700000000000000003", creator_name: "random clips", caption: "a candle haul that has nothing to do with the shop", category: null, relevance_score: 0.1, trend_score: 0.05 }),
  row({
    video_id: "youtube:yt0001",
    platform: "youtube",
    link: "https://www.youtube.com/shorts/yt0001",
    creator_name: "Counter Girl",
    caption: "Skincare skit at the counter #skincare #skit",
    shares: 0,
    share_rate: 0,
    category: "skincare",
    velocity_views: 120000,
    trend_score: 0.9,
    cover_key: "trends/covers/yt0001.jpg",
  }),
  row({
    video_id: "youtube:yt0002",
    platform: "youtube",
    link: "https://www.youtube.com/shorts/yt0002",
    creator_name: "Lanka Beauty",
    caption: "Sri Lankan makeup counter skit",
    shares: 0,
    share_rate: 0,
    category: "sri-lanka",
    region_tag: "lk",
    trend_score: 0.4,
  }),
  row({
    video_id: "7700000000000000009",
    creator_name: "counter girl",
    caption: "POV: the beauty advisor finds you the perfect shade",
    status: "shortlisted",
    video_status: "saved",
    video_key: "trends/videos/9.mp4",
    shortlisted_at: iso(0),
    expires_at: iso(-30),
  }),
  row({
    video_id: "youtube:yt0003",
    platform: "youtube",
    link: "https://www.youtube.com/shorts/yt0003",
    creator_name: "Skin Doctor",
    caption: "Serum order explained in 40 seconds",
    shares: 0,
    share_rate: 0,
    status: "shortlisted",
    video_status: "embed",
    shortlisted_at: iso(0),
  }),
];

function withCovers(items) {
  return items.map(({ cover_key: key, ...rest }) => ({
    ...rest,
    cover_url: key ? `/e2e-assets/cover?key=${encodeURIComponent(key)}` : null,
  }));
}

async function mock(page, { items = ITEMS } = {}) {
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
  page.on("response", (response) => {
    if (response.status() >= 400) failures.push(`http ${response.status()}: ${response.url()}`);
  });

  await page.route("**/e2e-assets/cover?*", (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
      "base64",
    ),
  }));
  await page.route("https://www.youtube.com/embed/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><title>yt</title><body style='margin:0;background:#111;color:#fff'>YouTube embed</body>",
  }));
  await page.route("https://www.instagram.com/reel/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><title>ig</title><body style='margin:0;background:#111;color:#fff'>Instagram embed</body>",
  }));
  await page.route("https://www.facebook.com/plugins/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><title>fb</title><body style='margin:0;background:#111;color:#fff'>Facebook embed</body>",
  }));
  await page.route("https://www.tiktok.com/embed/**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<!doctype html><title>tt</title><body style='margin:0;background:#111;color:#fff'>TikTok embed</body>",
  }));
  await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(
    json({ items: withCovers(items), categories: CATEGORIES, workerEnabled: true }),
  ));
  await page.route(/\/api\/trends\/seeds(\?.*)?$/, (route) => route.fulfill(json({ seeds: [] })));
  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(json({
    seedCount: 8, resultsPerSeed: 15, resultsCap: 120, requestedResults: 120,
    costPerResultUsd: 0.006, estimatedCostUsd: 0.72, isEstimate: true,
  })));
  const scanPosts = [];
  await page.route(/\/api\/trends\/scans(\?.*)?$/, (route) => {
    if (route.request().method() === "POST") {
      scanPosts.push(route.request().postDataJSON());
      return route.fulfill(json({ run: { id: "run-1", status: "queued" }, estimate: 0, isEstimate: true }, 201));
    }
    return route.fulfill(json({
      runs: [], active: null, seedCount: 23, seedCountByPlatform: { tiktok: 8, youtube: 4, instagram: 6, facebook: 5 },
    }));
  });
  return { failures, scanPosts };
}

async function open(page) {
  await page.goto("/trends");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await expect(page.getByTestId("trends-scan-button")).toBeVisible();
  await expect(page.getByTestId("trends-grid")).toBeVisible();
}

const shot = (page, name) => page.screenshot({
  path: `test-results/screens/trends-platforms/${name}.png`,
  animations: "disabled",
  fullPage: false,
});

async function noHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - window.innerWidth,
    shell: (() => {
      const shell = document.querySelector(".tr-shell");
      return shell ? shell.scrollWidth - shell.clientWidth : 0;
    })(),
  }));
  expect(overflow.doc, `${label}: page scrolls sideways`).toBeLessThanOrEqual(1);
  expect(overflow.shell, `${label}: Trends shell overflows`).toBeLessThanOrEqual(1);
}

test.describe("Trends platforms", () => {
  test("platform tabs: all four platforms are active, none says 'Soon'", async ({ page }) => {
    const { failures } = await mock(page);
    await open(page);

    const tabs = page.getByTestId("trends-platform-tabs");
    await expect(tabs.getByRole("tab", { name: /TikTok/ })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("trends-platform-count-tiktok")).toHaveText("4");
    await expect(page.getByTestId("trends-platform-count-youtube")).toHaveText("3");
    for (const id of ["instagram", "facebook"]) {
      const tab = page.getByTestId(`trends-platform-tab-${id}`);
      await expect(tab).toBeEnabled();
      await expect(tab).not.toContainText("Soon");
    }

    // TikTok tab: only TikTok reels, each tagged TikTok.
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(3); // the low-relevance one is hidden
    for (const badge of await page.getByTestId("trend-platform-badge").all()) {
      await expect(badge).toHaveText("TikTok");
    }

    await page.getByTestId("trends-platform-tab-youtube").click();
    await expect(page.getByTestId("trends-platform-tab-youtube")).toHaveAttribute("aria-selected", "true");
    // Three YouTube reels: shortlisted reels stay in Latest Trends, as before.
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(3);
    for (const badge of await page.getByTestId("trend-platform-badge").all()) {
      await expect(badge).toHaveText("YouTube");
    }
    // YouTube has no share counts: never a made-up "0.0% share rate".
    await expect(page.getByText(/share rate/)).toHaveCount(0);
    // Velocity only where a real number exists.
    await expect(page.getByTestId("trend-velocity-chip")).toHaveCount(1);
    await expect(page.getByTestId("trend-velocity-chip")).toContainText("+120K views since last scan");
    await expect(page.getByTestId("trend-category-chip").first()).toBeVisible();

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("default sort is the trend score, best first", async ({ page }) => {
    const { failures } = await mock(page);
    await open(page);
    await page.getByTestId("trends-platform-tab-youtube").click();
    const ids = await page.locator("[data-testid^='trend-card-']").evaluateAll(
      (nodes) => nodes.map((node) => node.getAttribute("data-testid")),
    );
    // trend_score 0.9, 0.5, 0.4.
    expect(ids).toEqual([
      "trend-card-youtube:yt0001",
      "trend-card-youtube:yt0003",
      "trend-card-youtube:yt0002",
    ]);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("category, region and low-relevance filters", async ({ page }) => {
    const { failures } = await mock(page);
    await open(page);
    const cards = page.locator("[data-testid^='trend-card-']");

    await page.getByTestId("trends-category").selectOption("sri-lanka");
    await expect(cards).toHaveCount(1);
    await page.getByTestId("trends-category").selectOption("none");
    await expect(cards).toHaveCount(0); // the only uncategorised reel is low relevance (hidden)
    await page.getByTestId("trends-show-low").check();
    await expect(cards).toHaveCount(1);
    await page.getByTestId("trends-category").selectOption("all");
    await expect(cards).toHaveCount(4);
    await page.getByTestId("trends-show-low").uncheck();

    await page.getByTestId("trends-region-lk").click();
    await expect(page.getByTestId("trends-region-lk")).toHaveAttribute("aria-pressed", "true");
    await expect(cards).toHaveCount(1);
    await page.getByTestId("trends-region-global").click();
    await expect(cards).toHaveCount(2);
    await page.getByTestId("trends-region-both").click();
    await expect(cards).toHaveCount(3);

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("a YouTube reel opens the YouTube embed and links back to YouTube", async ({ page }) => {
    const { failures } = await mock(page);
    await open(page);
    await page.getByTestId("trends-platform-tab-youtube").click();
    await page.getByTestId("trend-card-youtube:yt0001").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("trends-embed")).toHaveAttribute(
      "src",
      /^https:\/\/www\.youtube\.com\/embed\/yt0001\?/,
    );
    await expect(dialog.getByRole("link", { name: /Open on YouTube/ })).toHaveAttribute(
      "href",
      "https://www.youtube.com/shorts/yt0001",
    );
    await expect(dialog.getByTestId("trend-platform-badge")).toHaveText("YouTube");
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("Shortlist keeps every platform together and can filter by platform", async ({ page }) => {
    const { failures } = await mock(page);
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("trends-shortlist")).toBeVisible();
    await expect(page.getByTestId("trends-platform-tab-all")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("trends-platform-count-all")).toHaveText("2");
    await expect(page.locator("[data-testid^='shortlist-']").filter({ has: page.getByTestId("trend-platform-badge") })).toHaveCount(2);

    // A YouTube reel is played from YouTube: Watch, not "Play saved".
    await expect(page.getByTestId("shortlist-watch")).toHaveCount(1);
    await expect(page.getByTestId("shortlist-play")).toHaveCount(1);
    await expect(page.getByTestId("shortlist-video-status").filter({ hasText: "Plays on its platform" })).toHaveCount(1);

    await page.getByTestId("trends-platform-tab-youtube").click();
    await expect(page.getByTestId("trend-platform-badge")).toHaveCount(1);
    await expect(page.getByTestId("shortlist-watch")).toBeVisible();
    await expect(page.getByText("Open on YouTube")).toBeVisible();

    await page.getByTestId("shortlist-watch").click();
    await expect(page.getByTestId("trends-embed")).toHaveAttribute("src", /youtube\.com\/embed\/yt0003/);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("scanning YouTube sends the platform and quotes $0", async ({ page }) => {
    const { failures, scanPosts } = await mock(page);
    await open(page);
    await page.getByTestId("trends-platform-tab-youtube").click();
    await page.getByTestId("trends-scan-button").click();
    const dialog = page.getByRole("dialog", { name: "Confirm Trends scan" });
    await expect(dialog.getByRole("heading")).toHaveText("Scan YouTube for new Shorts?");
    await expect(page.getByTestId("trends-estimate-free")).toContainText("$0.000");
    await expect(page.getByTestId("trends-estimate")).toHaveCount(0);
    await page.getByTestId("trends-confirm-scan").click();
    await expect.poll(() => scanPosts.length).toBe(1);
    expect(scanPosts[0].platform).toBe("youtube");
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("empty platform shows an explicit message, not a blank grid", async ({ page }) => {
    const { failures } = await mock(page, { items: ITEMS.filter((entry) => entry.platform === "tiktok") });
    await open(page);
    await page.getByTestId("trends-platform-tab-youtube").click();
    await expect(page.getByTestId("trends-empty")).toContainText("No trends match these filters yet on YouTube");
    expect(failures, failures.join("\n")).toEqual([]);
  });

  for (const viewport of WIDTHS) {
    test(`layout at ${viewport.name}: no overflow, badges inside covers, tabs and filters fit`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const { failures } = await mock(page);
      await open(page);
      await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));

      await noHorizontalOverflow(page, "latest/tiktok");
      await shot(page, `latest-tiktok-${viewport.name}`);

      // Every platform badge sits inside its cover, clear of the likes pill.
      const geometry = await page.locator(".tr-cover-wrap").evaluateAll((wraps) => wraps.map((wrap) => {
        const box = wrap.getBoundingClientRect();
        const badge = wrap.querySelector(".tr-platform-badge")?.getBoundingClientRect();
        const likes = wrap.querySelector(".tr-likes")?.getBoundingClientRect();
        return {
          inside: badge
            ? badge.left >= box.left - 0.5 && badge.top >= box.top - 0.5
              && badge.right <= box.right + 0.5 && badge.bottom <= box.bottom + 0.5
            : false,
          clear: badge && likes ? badge.bottom <= likes.top : true,
        };
      }));
      expect(geometry.length).toBeGreaterThan(0);
      for (const entry of geometry) {
        expect(entry.inside, "badge must sit inside the cover").toBe(true);
        expect(entry.clear, "badge must not overlap the likes pill").toBe(true);
      }

      // The filter bar and the platform tabs wrap inside the viewport.
      for (const testId of ["trends-platform-tabs", "trends-region", "trends-category"]) {
        const box = await page.getByTestId(testId).boundingBox();
        expect(box.x, `${testId} left edge`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${testId} right edge`).toBeLessThanOrEqual(viewport.width + 1);
      }

      await page.getByTestId("trends-platform-tab-youtube").click();
      await noHorizontalOverflow(page, "latest/youtube");
      await shot(page, `latest-youtube-${viewport.name}`);

      await page.getByTestId("trend-card-youtube:yt0001").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByTestId("trends-embed")).toBeVisible();
      // The decisions stay reachable without scrolling the page.
      const hide = await page.getByTestId("trends-popup-hide").boundingBox();
      expect(hide.y + hide.height, "Not relevant stays inside the viewport").toBeLessThanOrEqual(viewport.height);
      await shot(page, `popup-youtube-${viewport.name}`);
      await page.keyboard.press("Escape");

      await page.getByRole("tab", { name: /Shortlist/ }).click();
      await expect(page.getByTestId("trends-shortlist")).toBeVisible();
      await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));
      await noHorizontalOverflow(page, "shortlist");
      await shot(page, `shortlist-${viewport.name}`);

      expect(failures, failures.join("\n")).toEqual([]);
    });
  }
});


// ------------------------------------------------------------ Instagram + Facebook ---
const SOCIAL_ITEMS = [
  // The page opens on the TikTok tab, so it needs one reel for the grid to exist.
  row(),
  row({
    video_id: "instagram:DZc4kmLu2YN", platform: "instagram",
    link: "https://www.instagram.com/reel/DZc4kmLu2YN/", creator_name: "jocelyn", creator_followers: 68747,
    views: 120000, likes: 4000, comments: 39, shares: 0, share_rate: null, outlier: 1.7,
    caption: "my skincare routine #skincare", category: "skincare", trend_score: 0.8,
  }),
  row({
    video_id: "instagram:HIDDEN1abc", platform: "instagram",
    link: "https://www.instagram.com/reel/HIDDEN1abc/", creator_name: "glow.lk", creator_followers: null,
    views: 0, likes: 900, comments: 12, shares: 0, share_rate: null, outlier: null,
    caption: "grwm skincare at the counter", category: "skincare", trend_score: 0.4,
  }),
  row({
    video_id: "instagram:SAVED5abcd", platform: "instagram",
    link: "https://www.instagram.com/reel/SAVED5abcd/", creator_name: "saved.one", views: 90000,
    caption: "skincare skit saved", status: "shortlisted", video_status: "saved",
    video_key: "trends/videos/instagram_SAVED5abcd.mp4", shortlisted_at: iso(0), expires_at: iso(-30),
  }),
  row({
    video_id: "facebook:1485223003254149", platform: "facebook",
    link: "https://www.facebook.com/reel/1485223003254149/", creator_name: "Gabi's Vintage",
    creator_followers: null, views: 0, likes: 18467, comments: 92, shares: 236, share_rate: null, outlier: null,
    caption: "The century may change, but the impossible standards don't: my skincare routine",
    category: "skincare", trend_score: 0.7,
  }),
  row({
    video_id: "facebook:812004117775568", platform: "facebook",
    link: "https://www.facebook.com/reel/812004117775568/", creator_name: "The Awesome Lawsons",
    creator_followers: null, views: 0, likes: 6713, comments: 53, shares: 193, share_rate: null, outlier: null,
    caption: "Skincare Routine, Who can relate? #comedy", category: "skits", trend_score: 0.5,
  }),
  row({
    video_id: "facebook:555000111222", platform: "facebook",
    link: "https://www.facebook.com/reel/555000111222/", creator_name: "Fallback Page",
    views: 0, likes: 3000, comments: 10, shares: 20, share_rate: null, outlier: null,
    caption: "skincare skit shortlisted but the download failed", status: "shortlisted",
    video_status: "link", shortlisted_at: iso(0), expires_at: null,
  }),
];

test.describe("Trends Instagram and Facebook", () => {
  test("tabs show counts and each platform only its own reels, badged", async ({ page }) => {
    const { failures } = await mock(page, { items: SOCIAL_ITEMS });
    await open(page);
    await expect(page.getByTestId("trends-platform-count-instagram")).toHaveText("3");
    await expect(page.getByTestId("trends-platform-count-facebook")).toHaveText("3");

    await page.getByTestId("trends-platform-tab-instagram").click();
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(3);
    for (const badge of await page.getByTestId("trend-platform-badge").all()) {
      await expect(badge).toHaveText("Instagram");
    }
    // A hidden play count is said, never printed as "0 views".
    await expect(page.getByTestId("trend-views-unknown")).toHaveCount(1);
    await expect(page.getByText("0 views")).toHaveCount(0);

    await page.getByTestId("trends-platform-tab-facebook").click();
    for (const badge of await page.getByTestId("trend-platform-badge").all()) {
      await expect(badge).toHaveText("Facebook");
    }
    // Facebook never shows views: every card says so, and no made-up share rate.
    await expect(page.getByTestId("trend-views-unknown")).toHaveCount(3);
    await expect(page.getByText(/share rate/)).toHaveCount(0);
    // ...and a views floor means nothing there, so the box is not offered.
    await expect(page.getByTestId("trends-min-views")).toHaveCount(0);
    await page.getByTestId("trend-card-facebook:1485223003254149").click();
    await expect(page.getByTestId("popup-views-unknown")).toBeVisible();
    await expect(page.getByRole("dialog").getByText("0 views")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByTestId("trends-platform-tab-instagram").click();
    await expect(page.getByTestId("trends-min-views")).toBeVisible();
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("an Instagram reel previews in Instagram's embed; a Facebook reel in Facebook's", async ({ page }) => {
    const { failures } = await mock(page, { items: SOCIAL_ITEMS });
    await open(page);
    await page.getByTestId("trends-platform-tab-instagram").click();
    await page.getByTestId("trend-card-instagram:DZc4kmLu2YN").click();
    const dialog = page.getByRole("dialog");
    await expect(page.getByTestId("trends-embed")).toHaveAttribute(
      "src", "https://www.instagram.com/reel/DZc4kmLu2YN/embed",
    );
    await expect(dialog.getByRole("link", { name: /Open on Instagram/ })).toHaveAttribute(
      "href", "https://www.instagram.com/reel/DZc4kmLu2YN/",
    );
    await page.keyboard.press("Escape");

    await page.getByTestId("trends-platform-tab-facebook").click();
    await page.getByTestId("trend-card-facebook:1485223003254149").click();
    await expect(page.getByTestId("trends-embed")).toHaveAttribute(
      "src", /^https:\/\/www\.facebook\.com\/plugins\/video\.php\?href=https%3A%2F%2Fwww\.facebook\.com%2Freel%2F1485223003254149%2F/,
    );
    await expect(page.getByRole("dialog").getByRole("link", { name: /Open on Facebook/ })).toBeVisible();
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("Shortlist: a saved Instagram reel plays, a Facebook fallback links out", async ({ page }) => {
    const { failures } = await mock(page, { items: SOCIAL_ITEMS });
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("trends-platform-count-all")).toHaveText("2");
    // Instagram saved to storage: Play saved, with the 30-day expiry line.
    await expect(page.getByTestId("shortlist-play")).toHaveCount(1);
    // Facebook whose download failed: no dead player, a plain "open it there" state.
    await expect(page.getByTestId("shortlist-video-status").filter({ hasText: "Open on Facebook to watch" })).toHaveCount(1);
    await expect(page.getByRole("link", { name: /Open on Facebook/ })).toHaveAttribute(
      "href", "https://www.facebook.com/reel/555000111222/",
    );
    await expect(page.getByTestId("trends-retry-button")).toHaveCount(0);
    await page.getByTestId("trends-platform-tab-instagram").click();
    await expect(page.getByTestId("trend-platform-badge")).toHaveCount(1);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("scanning Facebook quotes its own estimate and posts its own platform and size", async ({ page }) => {
    const { failures, scanPosts } = await mock(page, { items: SOCIAL_ITEMS });
    await open(page);
    await page.getByTestId("trends-platform-tab-facebook").click();
    await page.getByTestId("trends-scan-button").click();
    const dialog = page.getByRole("dialog", { name: "Confirm Trends scan" });
    await expect(dialog.getByRole("heading")).toHaveText("Scan Facebook for new reels?");
    await expect(dialog).toContainText("last 365 days");
    // 5 sources x 10 reels x $0.006
    await expect(page.getByTestId("trends-estimate")).toContainText("$0.300");
    await page.getByTestId("trends-confirm-scan").click();
    await expect.poll(() => scanPosts.length).toBe(1);
    expect(scanPosts[0]).toMatchObject({ platform: "facebook", resultsPerSeed: 10 });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  for (const viewport of WIDTHS) {
    test(`layout at ${viewport.name}: Instagram/Facebook cards, popup and shortlist fit`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const { failures } = await mock(page, { items: SOCIAL_ITEMS });
      await open(page);
      for (const id of ["instagram", "facebook"]) {
        await page.getByTestId(`trends-platform-tab-${id}`).click();
        await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));
        await noHorizontalOverflow(page, `latest/${id}`);
        await shot(page, `latest-${id}-${viewport.name}`);
      }
      await page.getByTestId("trend-card-facebook:1485223003254149").click();
      await expect(page.getByTestId("trends-embed")).toBeVisible();
      const hide = await page.getByTestId("trends-popup-hide").boundingBox();
      expect(hide.y + hide.height, "Not relevant stays inside the viewport").toBeLessThanOrEqual(viewport.height);
      await shot(page, `popup-facebook-${viewport.name}`);
      await page.keyboard.press("Escape");
      await page.getByRole("tab", { name: /Shortlist/ }).click();
      await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));
      await noHorizontalOverflow(page, "shortlist/social");
      await shot(page, `shortlist-social-${viewport.name}`);
      expect(failures, failures.join("\n")).toEqual([]);
    });
  }
});
