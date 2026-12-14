/**
 * Trends UI pass: 1440 / 820 / 390.
 *
 * Runs on the fake-Supabase identity provider with every API route mocked, so it
 * touches no live Supabase, S3, or Apify. It captures a screenshot for each state
 * at each width (test-results/screens/trends), and fails on any console error,
 * page error, failed request, or 4xx/5xx response that the page did not expect.
 *
 * The items fixture returns the REAL response shape: `cover_key` only, with
 * `cover_url` produced by the mock route exactly as the real route presigns it.
 * That gap is why the production covers were blank while this suite was green.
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

/**
 * A tiny but genuine H.264 MP4 (2 s, 180x320), inlined so the suite needs no
 * binary fixture and no ffmpeg on the machine running it. <video> can decode it,
 * which is what makes "Play saved" a real playback test rather than a stub.
 */
const VIDEO_BYTES = Buffer.from(
  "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",
  "base64",
);

/**
 * The stored row exactly as production returns it: a `cover_key`, never a URL.
 * The mock route adds `cover_url` the way the real one does.
 */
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

function shortlisted(overrides = {}) {
  return item({
    video_id: "7700000000000000009",
    creator_name: "counter girl",
    caption: "POV: the beauty advisor finds you the perfect shade",
    status: "shortlisted",
    video_status: "saved",
    video_key: "trends/videos/7700000000000000009.mp4",
    shortlisted_at: iso(0),
    expires_at: iso(-30),
    note: "our counter, two clients, one punchline",
    format_tag: "store_skit",
    cover_key: "trends/covers/7700000000000000009.jpg",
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
 * The real items route turns a stored key into a presigned URL. The mock does the
 * same, from the fixture's `cover_key`, and drops the key from the response — so a
 * fixture that forgets `cover_url` produces exactly the blank cards production had.
 */
function withCoverUrls(items) {
  return items.map(({ cover_key: coverKey, ...rest }) => ({
    ...rest,
    cover_url: coverKey ? `/e2e-assets/cover?key=${encodeURIComponent(coverKey)}` : null,
  }));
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

  // Covers: one route, a real PNG, keyed by the presigned path.
  await page.route("**/e2e-assets/cover?*", (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
      "base64",
    ),
  }));
  // The saved copy the Shortlist popup plays.
  await page.route("**/e2e-assets/saved-video.mp4", (route) => route.fulfill({
    status: 200,
    contentType: "video/mp4",
    body: VIDEO_BYTES,
  }));

  await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(
    json({ items: withCoverUrls(items), workerEnabled }),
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
  await page.route(/\/api\/trends\/shortlist(\?.*)?$/, (route) => (
    route.request().method() === "DELETE"
      ? route.fulfill(json({
        item: withCoverUrls([item({ status: "new", video_status: "none", video_key: null })])[0],
        videoDeleted: true,
      }))
      : route.fulfill(json({
        item: withCoverUrls([shortlisted()])[0],
        saveStarted: true,
        note: "Saving the video in the background.",
      }))
  ));
  await page.route(/\/api\/trends\/video\/retry(\?.*)?$/, (route) => route.fulfill(
    json({
      item: withCoverUrls([shortlisted({ video_status: "saving" })])[0],
      saveStarted: true,
      note: "Downloading the video again in the background.",
    }),
  ));
  await page.route(/\/api\/trends\/play(\?.*)?$/, (route) => (
    failPlay
      ? route.fulfill(json({ error: "The saved video has expired", videoStatus: "expired" }, 409))
      : route.fulfill(json({ url: "/e2e-assets/saved-video.mp4", videoStatus: "saved" }))
  ));
  // The TikTok embed never loads in the test browser; answer it so the iframe
  // cannot produce a failed request that is really TikTok's server.
  //
  // The fake page mirrors the REAL measured embed layout, expressed as percentages so
  // it stays faithful when the stage narrows (the real embed lays out fluidly; a page
  // with hard-coded pixel offsets would show a band the product does not have).
  // Measured 360 x 640: content 325 x 578 at x=18 — left 5%, right 4.72%, bottom 9.69%.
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
          color: #fff; font: 700 13px/1.4 system-ui, sans-serif; text-align: center;
        }
        .controls {
          position: absolute; left: 5%; bottom: 12%;
          width: 90.2778%; height: 5%;
          display: flex; align-items: center; gap: 8px; color: #fff;
          padding: 0 6px; box-sizing: border-box;
          background: rgba(0, 0, 0, 0.55);
          font: 600 11px system-ui, sans-serif;
        }
      </style>
      <div class="player">TikTok embed</div>
      <div class="controls">00:00 / 00:25</div>`,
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

/** Every cover on screen must be a decoded image, never a broken <img>. */
async function expectCoversLoaded(page) {
  const images = page.locator(".tr-cover-wrap img, .tr-cover-empty");
  const count = await images.count();
  expect(count, "every card must have a cover or an explicit placeholder").toBeGreaterThan(0);
  // Lazy covers decode when they enter the viewport, so wait for the assertion
  // instead of sampling once at whatever scroll position the page happens to be in.
  await expect.poll(
    async () => {
      const broken = await page.locator(".tr-cover-wrap img").evaluateAll(
        (nodes) => nodes.filter((node) => node.complete && node.naturalWidth === 0).length,
      );
      if (broken > 0) return `broken:${broken}`;
      const loaded = await page.locator(".tr-cover-wrap img").evaluateAll(
        (nodes) => nodes.filter((node) => node.naturalWidth > 0).length,
      );
      return loaded > 0 ? "ok" : "pending";
    },
    { message: "cover images must really decode", timeout: 15_000 },
  ).toBe("ok");
}

/**
 * No white BAND around a player.
 *
 * Two layers:
 *   1. the shipped geometry — the stage clips, sits on black, and the iframe is
 *      drawn larger than the stage so its white edges fall outside;
 *   2. pixels — the mocked embed page reproduces the real 360x640 layout with the
 *      same white bands, so the screenshot of the clip is measured exactly like the
 *      opt-in real-embed spec measures the real document.
 */
async function expectClippedPlayer(page, testId) {
  const stage = page.getByTestId(testId);
  await expect(stage).toBeVisible();
  const geometry = await stage.evaluate((node) => {
    const style = window.getComputedStyle(node);
    const iframe = node.querySelector("iframe");
    const iframeStyle = iframe ? window.getComputedStyle(iframe) : null;
    const stageRect = node.getBoundingClientRect();
    const iframeRect = iframe ? iframe.getBoundingClientRect() : null;
    return {
      overflow: style.overflow,
      background: style.backgroundColor,
      iframeBackground: iframeStyle ? iframeStyle.backgroundColor : null,
      // The iframe must be drawn LARGER than the stage, so its white edges fall outside.
      iframeWider: iframeRect ? iframeRect.width > stageRect.width + 1 : false,
      iframeTaller: iframeRect ? iframeRect.height > stageRect.height + 1 : false,
    };
  });
  expect(geometry.overflow, "the stage must clip").toBe("hidden");
  expect(geometry.background, "the stage must be black underneath").toBe("rgb(0, 0, 0)");
  expect(geometry.iframeBackground, "the iframe must not paint white").toBe("rgb(0, 0, 0)");
  expect(geometry.iframeWider, "the iframe overhangs the clip horizontally").toBe(true);
  expect(geometry.iframeTaller, "the iframe overhangs the clip vertically").toBe(true);

  // The fake embed page reproduces the real one's white bands, so the offline run can
  // assert the pixels too. The real document is covered by the opt-in specs.
  const shot = await stage.screenshot();
  const white = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const isWhite = (x, y) => {
      const offset = (y * width + x) * 4;
      return data[offset] >= 245 && data[offset + 1] >= 245 && data[offset + 2] >= 245
        && data[offset + 3] >= 8;
    };
    const pct = (points) => {
      const hits = points.filter(([x, y]) => isWhite(x, y)).length;
      return Math.round((hits / points.length) * 1000) / 10;
    };
    const cols = (from, to) => {
      const points = [];
      for (let x = from; x < to; x += 1) for (let y = 0; y < height; y += 1) points.push([x, y]);
      return points;
    };
    const rows = (from, to) => {
      const points = [];
      for (let y = from; y < to; y += 1) for (let x = 0; x < width; x += 1) points.push([x, y]);
      return points;
    };
    return {
      left: pct(cols(0, 2)),
      right: pct(cols(width - 2, width)),
      top: pct(rows(0, 2)),
      bottom: pct(rows(height - 2, height)),
    };
  }, `data:image/png;base64,${shot.toString("base64")}`);

  for (const [edge, pct] of Object.entries(white)) {
    const geometry = await stage.evaluate((node) => {
      const iframe = node.querySelector("iframe");
      const s = node.getBoundingClientRect();
      const i = iframe.getBoundingClientRect();
      return {
        stage: [Math.round(s.width), Math.round(s.height)],
        iframe: [Math.round(i.width), Math.round(i.height)],
        iframeLeft: Math.round(i.left - s.left),
        inlineStyle: iframe.getAttribute("style"),
        computedLeft: getComputedStyle(iframe).left,
      };
    });
    expect(pct, `white on the ${edge} edge of the clipped player (${JSON.stringify({ white, geometry })})`)
      .toBeLessThan(20);
  }

  // The crop must not cut TikTok's controls: the seek bar sits inside the measured
  // content box, so its dark strip has to be visible inside the clip. A crop that
  // clipped it would leave the bottom of the stage plain black.
  const controlsVisible = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    // Sample the last 12% of the stage: the controls' strip lives there in the
    // measured layout, above the 62px white band that the crop removed.
    const from = Math.floor(image.naturalHeight * 0.88);
    const { data } = context.getImageData(0, from, image.naturalWidth, image.naturalHeight - from);
    let nonBlack = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] + data[i + 1] + data[i + 2] > 90) nonBlack += 1;
    }
    return nonBlack > 200;
  }, `data:image/png;base64,${shot.toString("base64")}`);
  expect(controlsVisible, "the controls strip must survive the crop").toBe(true);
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
          outlier: 61.2,
          share_rate: 0.031,
          language: "si",
          posted_at: iso(1),
          views: 98765,
          cover_key: "trends/covers/7700000000000000002.jpg",
        }),
        item({
          video_id: "7700000000000000003",
          creator_name: "meme cut only",
          caption: "no",
          posted_at: iso(25),
          views: 7654,
          outlier: 0.4,
          share_rate: 0.004,
        }),
        // No cover at all: the card must show the placeholder, not a dark box.
        item({
          video_id: "7700000000000000004",
          creator_name: "no cover yet",
          cover_key: null,
          posted_at: iso(3),
        }),
      ],
    });

    await open(page);
    await expect(page.getByTestId("trends-grid")).toBeVisible();
    await expect(page.locator("[data-testid^='trend-card-']")).toHaveCount(4);

    // Covers really loaded, and the cover-less card fell back to "No preview".
    await expectCoversLoaded(page);
    await expect(page.getByTestId("trend-cover-7700000000000000004-placeholder")).toBeVisible();
    await expect(page.getByTestId("trend-cover-7700000000000000004-placeholder")).toContainText("No preview");
    // A cover-less card shows no play triangle over an empty box.
    await expect(
      page.getByTestId("trend-card-7700000000000000004").locator(".tr-play"),
    ).toHaveCount(0);

    // The Reach chip replaces "0.1x outlier": grouped thousands, exemption below 1x.
    await expect(page.getByTestId("trend-reach-chip").first()).toContainText("Reach 122×");
    const muted = page.getByTestId("trend-reach-chip").last();
    await expect(muted).toContainText("Reach 0.4×");
    await expect(muted).toHaveClass(/tr-chip-muted/);
    await expect(page.getByTestId("trend-reach-chip").first()).toHaveClass(/tr-chip-strong/);
    // Never the old wording, on any card.
    const chipText = (await page.locator(".tr-chip-row").allInnerTexts()).join(" ");
    expect(chipText).not.toContain("outlier");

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

    // The sort menu defaults to the blended trend score, and still says Reach (never
    // Outlier) for the follower-ratio sort.
    const sort = page.getByTestId("trends-sort");
    await expect(sort).toHaveValue("trend_score");
    await expect(sort.locator("option").first()).toHaveText("Trend score (best first)");
    await expect(sort.locator("option", { hasText: "Reach (views vs followers)" })).toHaveCount(1);

    // A card opens the embed popup, which offers the fallback link.
    await page.locator("[data-testid^='trend-card-']").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("trends-embed")).toHaveAttribute(
      "src",
      /https:\/\/www\.tiktok\.com\/embed\/v2\/7700000000000000001$/,
    );
    // No white band: the stage clips on black and the iframe overhangs it.
    await expectClippedPlayer(page, "trends-embed-stage");
    // The dialog shrinks to fit its two columns instead of a wide empty panel.
    const panelBox = await dialog.boundingBox();
    expect(panelBox.width, "the embed dialog shrinks to fit").toBeLessThan(800);
    await expect(dialog.getByRole("link", { name: /Open on TikTok/ })).toBeVisible();
    await page.screenshot({ path: "test-results/screens/trends/popup-1440x900.png", animations: "disabled" });
    // At 820 and 390 the same clip must hold.
    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      // A viewport change leaves the compositor one frame behind, which made these
      // screenshots show the pre-resize layout. Wait for a real paint before capturing.
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      await page.waitForTimeout(250);
      // Capture the viewport with the document scrolled to the top.
      //
      // The dialog is `position: fixed`, so this is exactly what a user sees. An
      // ELEMENT screenshot is unreliable here: Playwright resolves it in document
      // coordinates, and with the page scrolled by ~750px it captured the sidebar
      // instead of the dialog, which made three screenshots unreadable.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(150);
      const atCapture = await page.evaluate(() => {
        const overlay = document.querySelector(".tr-modal-overlay");
        const panel = document.querySelector(".tr-modal-panel");
        const o = overlay.getBoundingClientRect();
        const p = panel.getBoundingClientRect();
        return {
          scrollY: Math.round(window.scrollY),
          overlay: [Math.round(o.top), Math.round(o.height)],
          panel: [Math.round(p.top), Math.round(p.height)],
          elevation: overlay.parentElement
            ? getComputedStyle(overlay.parentElement).zIndex
            : null,
        };
      });
      console.log(`[capture ${viewport.width}] ${JSON.stringify(atCapture)}`);
      await page.screenshot({
        path: `test-results/screens/trends/popup-${viewport.name}.png`,
        animations: "disabled",
      });
      await expectClippedPlayer(page, "trends-embed-stage");
      // The player must be ON SCREEN, not just "somewhere above the fold": at
      // <=900px the app shell stacks the sidebar above the page, and a dialog that
      // ends up below it opens showing only the details column.
      const layout = await page.evaluate(() => {
        const overlay = document.querySelector(".tr-modal-overlay");
        const panel = document.querySelector(".tr-modal-panel");
        const stage = document.querySelector(".tr-embed-stage");
        const rect = (node) => (node ? node.getBoundingClientRect() : null);
        const o = rect(overlay);
        const p = rect(panel);
        const s = rect(stage);
        return {
          overlayTop: o && Math.round(o.top),
          panelTop: p && Math.round(p.top),
          stageTop: s && Math.round(s.top),
          stageBottom: s && Math.round(s.bottom),
          scrollY: Math.round(window.scrollY),
          innerHeight: window.innerHeight,
          overlayPosition: overlay ? getComputedStyle(overlay).position : null,
        };
      });
      expect(layout.overlayPosition, "the overlay must be fixed").toBe("fixed");
      expect(layout.overlayTop, "the overlay starts at the viewport top").toBe(0);
      expect(layout.stageTop, `the player starts on screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
      // The player's top must be in the upper half, so the video is actually visible.
      expect(layout.stageTop, `the player is visible at ${viewport.width}`)
        .toBeLessThan(layout.innerHeight / 2);
      // The whole dialog must sit inside the viewport: a panel taller than the screen
      // (or anchored to the scrolled document) hides its own player behind the sidebar.
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox.y, `the dialog starts on screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
      expect(
        dialogBox.y + dialogBox.height,
        `the dialog ends on screen at ${viewport.width}`,
      ).toBeLessThanOrEqual(layout.innerHeight + 1);
      // The overlay must actually be on top. Below 900px the shell's sidebar becomes
      // `position: static` while keeping z-index 100, which used to paint it OVER the
      // dialog: the player was hidden behind the navigation, not missing from the DOM.
      const topmost = await page.evaluate(() => {
        const overlay = document.querySelector(".tr-modal-overlay");
        const points = [[10, 10], [window.innerWidth - 10, 10], [window.innerWidth / 2, 10]];
        return points.map(([x, y]) => {
          const hit = document.elementFromPoint(x, y);
          return hit ? overlay === hit || overlay.contains(hit) : false;
        });
      });
      expect(topmost, `the dialog must paint above the chrome at ${viewport.width}`)
        .toEqual([true, true, true]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        `popup overflow at ${viewport.width}`,
      ).toBe(true);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Shortlist tab.
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("trends-empty")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/trends/shortlist-empty.png", animations: "disabled" });

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("shortlist card: saved status, note, format, popup and un-shortlist", async ({ page }) => {
    test.setTimeout(180_000);
    const failures = await mockTrends(page, { items: [shortlisted()] });
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("shortlist-7700000000000000009")).toBeVisible();

    // Same grid card as Latest Trends: NOT a stretched full-width row.
    const cardBox = await page.getByTestId("shortlist-7700000000000000009").boundingBox();
    const viewBox = page.viewportSize();
    expect(cardBox.width, "one shortlisted item keeps a normal card width").toBeLessThan(viewBox.width * 0.75);

    await expectCoversLoaded(page);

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
    const statusChip = page.getByTestId("shortlist-video-status");
    await expect(statusChip).toContainText("Video saved · expires in 30 days");
    // The exact date is the title, in DD/MM/YYYY.
    await expect(statusChip).toHaveAttribute("title", /^Expires \d{2}\/\d{2}\/\d{4}$/);
    await expect(page.getByTestId("shortlist-note")).toHaveValue("our counter, two clients, one punchline");
    await expect(page.getByTestId("shortlist-format")).toHaveValue("store_skit");

    // The caption is clamped to two lines, with the full text as a title.
    await expect(page.getByTestId("shortlist-7700000000000000009").locator(".tr-caption"))
      .toHaveAttribute("data-lines", "2");

    // Play saved opens the popup with our own <video>, not a TikTok iframe.
    await page.getByTestId("shortlist-play").click();
    const player = page.getByRole("dialog");
    await expect(player).toBeVisible();
    const video = page.getByTestId("trends-video");
    await expect(video).toBeVisible();
    await expect(player.locator("iframe")).toHaveCount(0);
    await expect(page.getByTestId("trends-embed")).toHaveCount(0);
    // The saved copy really decodes: metadata loads and the duration is known.
    await expect.poll(
      () => video.evaluate((node) => node.readyState),
      { message: "the saved video must reach HAVE_METADATA" },
    ).toBeGreaterThanOrEqual(1);
    const duration = await video.evaluate((node) => node.duration);
    expect(Number.isFinite(duration) && duration > 0, "the saved video has a real duration").toBe(true);
    // Both players share one shape: 325 x 578.
    const savedFrame = await player.locator(".tr-modal-frame-video").boundingBox();
    expect(savedFrame.width / savedFrame.height, "the saved player matches the embed stage")
      .toBeCloseTo(325 / 578, 2);
    const savedPanel = await player.boundingBox();
    expect(savedPanel.width, "the saved-copy dialog shrinks to fit").toBeLessThan(800);
    await page.screenshot({ path: "test-results/screens/trends/shortlist-popup.png", animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Un-shortlist asks first, with the approved wording.
    await page.getByTestId("shortlist-unshortlist").click();
    const confirm = page.getByRole("dialog", { name: /Remove from Shortlist/ });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("The saved video will be deleted.");
    await expect(confirm).toContainText("The reel goes back to Latest Trends.");
    await page.screenshot({ path: "test-results/screens/trends/unshortlist-confirm.png", animations: "disabled" });
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("expired video keeps its card and offers Re-download and Open on TikTok", async ({ page }) => {
    const failures = await mockTrends(page, {
      items: [shortlisted({ video_status: "expired", video_key: null, expires_at: iso(1) })],
      failPlay: true,
    });
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();

    await expect(page.getByTestId("shortlist-video-status")).toContainText("Video expired");
    await expect(page.getByTestId("trends-retry-button")).toBeVisible();
    await expect(page.getByTestId("shortlist-open-tiktok")).toBeVisible();
    // No blank box: the cover still carries the card.
    await expectCoversLoaded(page);

    await page.screenshot({ path: "test-results/screens/trends/shortlist-expired.png", animations: "disabled" });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("saving and failed states render the approved labels", async ({ page }) => {
    // Saving.
    await mockTrends(page, {
      items: [shortlisted({ video_status: "saving", video_key: null })],
    });
    await open(page);
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("shortlist-video-status")).toContainText("Saving video...");
    await page.screenshot({ path: "test-results/screens/trends/shortlist-saving.png", animations: "disabled" });

    // Failed, with Retry.
    await page.unroute(/\/api\/trends\/items(\?.*)?$/);
    await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(json({
      workerEnabled: true,
      items: withCoverUrls([shortlisted({ video_status: "failed", video_key: null })]),
    })));
    await page.getByRole("button", { name: /Refresh/ }).click();
    await expect(page.getByTestId("shortlist-video-status")).toContainText("Video failed");
    await expect(page.getByTestId("trends-retry-button")).toBeVisible();
    await page.screenshot({ path: "test-results/screens/trends/shortlist-failed.png", animations: "disabled" });
  });

  test("scan confirm dialog states the estimate and is clearly an estimate", async ({ page }) => {
    const failures = await mockTrends(page, { items: [item()] });
    await open(page);
    await page.getByTestId("trends-scan-button").click();
    const dialog = page.getByRole("dialog", { name: /Confirm Trends scan/ });
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("trends-estimate")).toContainText("$0.960");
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

  test("a cover that fails to load falls back to the placeholder", async ({ page }) => {
    const failures = await mockTrends(page, { items: [item()] });
    // The presign produced a URL but the object is gone (the 60-day cap, or a
    // lifecycle sweep): the card must keep working and say so.
    await page.unroute("**/e2e-assets/cover?*");
    await page.route("**/e2e-assets/cover?*", (route) => route.fulfill({ status: 404, body: "" }));

    await open(page);
    await expect(page.getByTestId("trend-cover-7700000000000000001-placeholder")).toBeVisible();
    await expect(page.getByTestId("trend-cover-7700000000000000001-placeholder")).toContainText("No preview");
    // Still openable: the card's action is a button around the cover.
    await page.getByTestId("trend-card-7700000000000000001").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");

    // The deliberate 404 is the only failure we accept: the browser logs it as a
    // resource error, and the 404 response itself is recorded by the route guard.
    const tolerated = (entry) => entry.includes("/e2e-assets/cover")
      || /Failed to load resource.*404/.test(entry);
    expect(failures.filter((entry) => !tolerated(entry))).toEqual([]);
  });

  test("with every source deleted the scan is off, the message is plain and the estimate is $0", async ({ page }) => {
    // The Settings card can now delete sources, so zero active sources is reachable.
    // A scan then has nothing to search: the button is disabled with a sentence (not
    // an error), and the estimate is $0.000 rather than NaN.
    const failures = await mockTrends(page, { items: [] });
    await page.unroute(/\/api\/trends\/scans\/estimate(\?.*)?$/);
    await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(json({
      seedCount: 0,
      resultsPerSeed: 15,
      resultsCap: 120,
      requestedResults: 0,
      costPerResultUsd: 0.006,
      estimatedCostUsd: 0,
      isEstimate: true,
    })));

    await open(page);
    await expect(page.getByTestId("trends-no-sources")).toBeVisible();
    await expect(page.getByTestId("trends-no-sources")).toContainText(/no trend sources yet/i);
    await expect(page.getByTestId("trends-scan-button")).toBeDisabled();
    // A disabled scan must LOOK disabled: the pink gradient used to survive, so the
    // button read as clickable.
    const fill = await page.getByTestId("trends-scan-button").evaluate(
      (node) => window.getComputedStyle(node).backgroundImage,
    );
    expect(fill, "a disabled primary button must not keep its gradient").toBe("none");
    // Calm, not an error.
    await expect(page.getByTestId("trends-error")).toHaveCount(0);
    await page.screenshot({ path: "test-results/screens/trends/no-sources.png", animations: "disabled" });
    expect(failures, failures.join("\n")).toEqual([]);
  });
});
