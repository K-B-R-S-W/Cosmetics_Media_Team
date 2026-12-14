/**
 * Latest Music UI pass: tab order, slim rows, sounds from our reels (first), the YouTube
 * Music chart (Sri Lanka / USA), the YouTube player with a saved clip, the reel player for
 * original sounds, the Background / Start / End tag, Copy name, Shortlist, and the
 * Shortlist > Reels | Music split with a type filter, at 1440 / 820 / 390.
 *
 * Every API route is mocked (no live Supabase, S3, Apify or YouTube call). Any console
 * error, page error, failed request or 4xx/5xx fails the test unless the test expects it.
 * Screenshots go to test-results/screens/trends-music.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "820x1180", width: 820, height: 1180 },
  { name: "390x844", width: 390, height: 844 },
];
const json = (body, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
const HOUR = 3_600_000;
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

function song(overrides = {}) {
  return {
    video_id: "lk0001", source: "chart", title_raw: "FA FA FA - Sing Along | O.M - Operation Mole | Dhanush | Divo Music",
    song: "Sing Along", artist: "FA FA FA", channel: "Divo Music", thumbnail_url: "https://i.ytimg.com/vi/lk0001/hq.jpg",
    link: "https://www.youtube.com/watch?v=lk0001", view_count: 4597484, regions: ["lk"], rank_lk: 1, rank_us: null,
    reel_count: 0, reel_platforms: [], status: "new", shortlisted_at: null, last_seen_at: iso(1), first_seen_at: iso(30),
    ...overrides,
  };
}

const SONGS = () => [
  song(),
  song({ video_id: "lk0002", title_raw: "Dinuli Damsandi | Angara Natum (අඟර නැටුම්) | Official Video", song: "Angara Natum", artist: "Dinuli Damsandi", rank_lk: 2, view_count: 1352870 }),
  song({ video_id: "lk0003", title_raw: "PALI BAGRA - සරස්වතී ( SARASWATHI ) OFFICIAL MUSIC VIDEO a very long title that must wrap inside the card without breaking the layout at 390 pixels", song: "සරස්වතී ( SARASWATHI )", artist: "PALI BAGRA", rank_lk: 3, view_count: 694987 }),
  song({ video_id: "us0001", title_raw: "Suzuki", song: "Suzuki", artist: "Fuerza Regida", channel: "Fuerza Regida - Topic", regions: ["us"], rank_lk: null, rank_us: 1, view_count: 2285811 }),
  song({ video_id: "sn0001", source: "sound", title_raw: "Mac Miller - The Spins (Official Audio)", song: "The Spins", artist: "Mac Miller", regions: [], rank_lk: null, reel_count: 1, reel_platforms: ["tiktok"], reel_video_id: "7700000000000000001", reel_platform: "tiktok", reel_views: 70000, sound_original: false, view_count: 90000000 }),
  song({ video_id: "tiktok-sound:777", source: "sound", title_raw: "original sound - mioxide", song: "original sound - mioxide", artist: "mio", channel: null, thumbnail_url: null, link: "https://www.tiktok.com/music/original-sound-777", sound_link: "https://www.tiktok.com/music/original-sound-777", regions: [], rank_lk: null, view_count: null, reel_count: 1, reel_platforms: ["tiktok"], reel_video_id: "7700000000000000009", reel_platform: "tiktok", reel_views: 2100000, sound_original: true }),
  song({ video_id: "instagram-sound:IG1", source: "sound", title_raw: "Original audio", song: "Original audio", artist: "kacishiers", channel: null, thumbnail_url: null, link: "https://www.instagram.com/reel/DF0wi6jTsdJ/", regions: [], rank_lk: null, view_count: null, reel_count: 1, reel_platforms: ["instagram"], reel_video_id: "instagram:DF0wi6jTsdJ", reel_platform: "instagram", reel_views: 12000, sound_original: true }),
];

const TIKTOK_ROW = {
  video_id: "7700000000000000001", platform: "tiktok", link: "https://www.tiktok.com/@c/video/7700000000000000001",
  creator_name: "beauty by sam", views: 512345, likes: 41234, comments: 220, shares: 8123, posted_at: iso(48),
  caption: "skincare skit", status: "new", video_status: "none", category: "skits", relevance_score: 0.8, region_tag: "global",
  cover_url: "/e2e-assets/cover?key=a", first_seen_at: iso(72), last_seen_at: iso(1),
};

async function mock(page, { songs = SONGS(), run = null, musicStatus = 200, musicShortlisted = 0 } = {}) {
  await installApiMocks(page);
  const state = { songs, run, posts: { refresh: 0, shortlist: [], remove: [], settings: [] }, failures: [] };
  page.on("console", (m) => { if (m.type() === "error") state.failures.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => state.failures.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => { if (!r.url().startsWith("data:")) state.failures.push(`requestfailed: ${r.url()}`); });
  page.on("response", (r) => { if (r.status() >= 400) state.failures.push(`http ${r.status()}: ${r.url()}`); });

  await page.route("**/e2e-assets/cover?*", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.route("https://i.ytimg.com/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.route("https://www.youtube.com/embed/**", (route) => route.fulfill({
    status: 200, contentType: "text/html",
    body: "<!doctype html><title>yt</title><body style='margin:0;background:#111;color:#fff'>YouTube player</body>",
  }));
  await page.route(/\/api\/trends\/items(\?.*)?$/, (route) => route.fulfill(
    json({ items: [TIKTOK_ROW], categories: [], workerEnabled: true, musicShortlisted }),
  ));
  await page.route(/\/api\/trends\/seeds(\?.*)?$/, (route) => route.fulfill(json({ seeds: [] })));
  await page.route(/\/api\/trends\/scans\/estimate(\?.*)?$/, (route) => route.fulfill(json({ seedCount: 8, resultsPerSeed: 15, resultsCap: 120, requestedResults: 120, costPerResultUsd: 0.006, estimatedCostUsd: 0.72, isEstimate: true })));
  await page.route(/\/api\/trends\/scans(\?.*)?$/, (route) => route.fulfill(json({ runs: [], active: null, seedCount: 8, seedCountByPlatform: { tiktok: 8, youtube: 4, instagram: 6, facebook: 5 } })));

  await page.route(/\/api\/trends\/music(\?.*)?$/, (route) => {
    if (musicStatus !== 200) return route.fulfill(json({ error: "boom" }, musicStatus));
    return route.fulfill(json({ items: state.songs, run: state.run }));
  });
  await page.route(/\/api\/trends\/music\/refresh$/, (route) => {
    state.posts.refresh += 1;
    state.run = { id: "r1", status: "running", started_at: iso(0), finished_at: null, error_msg: null };
    return route.fulfill(json({ queued: true, runId: "r1" }));
  });
  await page.route("https://www.tiktok.com/embed/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>tt</title><body style='margin:0;background:#111;color:#fff'>TikTok player</body>" }));
  await page.route("https://www.instagram.com/reel/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>ig</title><body style='margin:0;background:#111;color:#fff'>Instagram player</body>" }));
  await page.route(/\/api\/trends\/music\/settings$/, (route) => {
    const body = route.request().postDataJSON();
    state.posts.settings.push(body);
    state.songs = state.songs.map((s) => {
      if (s.video_id !== body.videoId) return s;
      const next = { ...s };
      if ("startSec" in body) { next.clip_start_sec = body.startSec; next.clip_end_sec = body.endSec; }
      if ("soundType" in body) next.sound_type = body.soundType;
      return next;
    });
    return route.fulfill(json({ item: state.songs.find((s) => s.video_id === body.videoId) }));
  });
  await page.route(/\/api\/trends\/music\/shortlist$/, (route) => {
    const req = route.request();
    const { videoId } = req.postDataJSON();
    const adding = req.method() === "POST";
    (adding ? state.posts.shortlist : state.posts.remove).push(videoId);
    state.songs = state.songs.map((s) => (s.video_id === videoId
      ? { ...s, status: adding ? "shortlisted" : "new", shortlisted_at: adding ? new Date().toISOString() : null }
      : s));
    return route.fulfill(json({ item: state.songs.find((s) => s.video_id === videoId) }));
  });
  return state;
}

async function openMusic(page, { chart = false } = {}) {
  await page.goto("/trends");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await expect(page.getByTestId("trends-scan-button")).toBeVisible();
  await page.getByRole("tab", { name: /Latest Music/ }).click();
  await expect(page.getByTestId("music-tab")).toBeVisible();
  if (chart) await page.getByTestId("music-source-chart").click();
}

const shot = (page, name) => page.screenshot({ path: `test-results/screens/trends-music/${name}.png`, animations: "disabled", fullPage: true });

async function noHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: page scrolls sideways`).toBeLessThanOrEqual(1);
}

test.describe("Trends Latest Music", () => {
  test("tab order is Latest Trends, Latest Music, Shortlist; music hides the scan button", async ({ page }) => {
    const state = await mock(page);
    await page.goto("/trends");
    await expect(page.getByTestId("trends-scan-button")).toBeVisible();
    const tabs = page.getByRole("tablist").first().getByRole("tab");
    await expect(tabs).toHaveText([/Latest Trends/, /Latest Music/, /Shortlist/]);
    await page.getByRole("tab", { name: /Latest Music/ }).click();
    await expect(page.getByTestId("music-tab")).toBeVisible();
    await expect(page.getByTestId("trends-scan-button")).toHaveCount(0);
    await page.getByRole("tab", { name: /Latest Trends/ }).click();
    await expect(page.getByTestId("trends-scan-button")).toBeVisible();
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("opens on the sounds from our reels (best reel first), then the ranked chart per region", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page);
    const cards = page.getByTestId("music-grid").getByRole("listitem");
    // reel sounds first, ordered by the best reel's views
    await expect(page.getByTestId("music-source-reels")).toHaveAttribute("aria-pressed", "true");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText("original sound - mioxide - mio");
    await expect(cards.nth(0).getByTestId("music-reels")).toHaveText("2.1M views on TikTok");
    await expect(cards.nth(0)).toContainText("Original sound on TikTok");
    await expect(cards.nth(1)).toContainText("The Spins - Mac Miller");
    await expect(cards.nth(2)).toContainText("Original audio - kacishiers");
    await expect(page.getByTestId("music-region")).toHaveCount(0);

    await page.getByTestId("music-source-chart").click();
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText("Sing Along - FA FA FA");
    await expect(cards.nth(0).getByTestId("music-rank")).toHaveText("#1 Sri Lanka");
    await expect(cards.nth(1)).toContainText("Angara Natum - Dinuli Damsandi");
    // the raw YouTube title stays visible so the team can judge the match
    await expect(cards.nth(0)).toContainText("Operation Mole");
    await page.getByTestId("music-region-us").click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Suzuki - Fuerza Regida");
    await expect(cards.first().getByTestId("music-rank")).toHaveText("#1 USA");
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("with no reel sounds the tab opens on the chart", async ({ page }) => {
    const state = await mock(page, { songs: SONGS().slice(0, 4) });
    await openMusic(page);
    await expect(page.getByTestId("music-source-chart")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("music-grid").getByRole("listitem")).toHaveCount(3);
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("an original sound plays as its reel in TikTok's player and links to the sound page", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page);
    await page.getByTestId("music-play-tiktok-sound:777").click();
    await expect(page.getByTestId("music-reel-embed")).toHaveAttribute("src", /^https:\/\/www\.tiktok\.com\/embed\/v2\/7700000000000000009$/);
    await expect(page.getByTestId("music-embed")).toHaveCount(0);
    await expect(page.getByTestId("music-clip-editor")).toHaveCount(0); // no clip for a reel
    await expect(page.getByTestId("music-reel-note")).toContainText("original sound");
    await expect(page.getByRole("dialog").getByRole("link", { name: /Open the sound on TikTok/ })).toHaveAttribute("href", "https://www.tiktok.com/music/original-sound-777");
    await page.keyboard.press("Escape");
    await page.getByTestId("music-play-instagram-sound:IG1").click();
    await expect(page.getByTestId("music-reel-embed")).toHaveAttribute("src", /instagram\.com\/reel\/DF0wi6jTsdJ\/embed/);
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("a song's clip: bad times are refused, a good clip is saved and plays only that part", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page, { chart: true });
    await page.getByTestId("music-play-lk0001").click();
    await expect(page.getByTestId("music-embed")).not.toHaveAttribute("src", /start=/);
    await page.getByTestId("music-clip-start").fill("1:00");
    await page.getByTestId("music-clip-end").fill("2:30");
    await page.getByTestId("music-clip-save").click();
    await expect(page.getByTestId("music-clip-error")).toContainText("at most 60 seconds");
    await page.getByTestId("music-clip-end").fill("0:50");
    await page.getByTestId("music-clip-save").click();
    await expect(page.getByTestId("music-clip-error")).toContainText("end must be after the start");
    await page.getByTestId("music-clip-start").fill("abc");
    await page.getByTestId("music-clip-save").click();
    await expect(page.getByTestId("music-clip-error")).toContainText("1:05");
    expect(state.posts.settings, "nothing invalid reaches the server").toEqual([]);

    await page.getByTestId("music-clip-start").fill("1:05");
    await page.getByTestId("music-clip-end").fill("1:25");
    await page.getByTestId("music-clip-save").click();
    await expect(page.getByTestId("music-clip-saved")).toBeVisible();
    expect(state.posts.settings).toEqual([{ videoId: "lk0001", startSec: 65, endSec: 85 }]);
    await expect(page.getByTestId("music-embed")).toHaveAttribute("src", /start=65&end=85/);
    await expect(page.getByTestId("music-dialog-clip")).toHaveText("1:05 - 1:25 (20 s)");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("music-card-lk0001").getByTestId("music-clip")).toHaveText("1:05 - 1:25 (20 s)");

    await page.getByTestId("music-play-lk0001").click();
    await page.getByTestId("music-clip-clear").click();
    await expect(page.getByTestId("music-embed")).not.toHaveAttribute("src", /start=/);
    expect(state.posts.settings.at(-1)).toEqual({ videoId: "lk0001", startSec: null, endSec: null });
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("tag a sound Background / Start / End, shortlist it, and filter the Shortlist by type", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page, { chart: true });
    await page.getByTestId("music-play-lk0001").click();
    await page.getByTestId("music-type-end").click();
    await expect(page.getByTestId("music-type-end")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("music-popup-shortlist").click();
    await expect(page.getByTestId("music-popup-shortlist")).toHaveText(/Shortlisted/);
    await page.keyboard.press("Escape");
    await page.getByTestId("music-play-lk0002").click();
    await page.getByTestId("music-type-background").click();
    await page.getByTestId("music-popup-shortlist").click();
    await expect(page.getByTestId("music-popup-shortlist")).toHaveText(/Shortlisted/);
    await page.keyboard.press("Escape");
    expect(state.posts.settings).toEqual([
      { videoId: "lk0001", soundType: "end" },
      { videoId: "lk0002", soundType: "background" },
    ]);

    await page.getByRole("tab", { name: /^Shortlist/ }).click();
    await page.getByTestId("shortlist-kind-music").click();
    const list = page.getByTestId("music-shortlist-grid").getByRole("listitem");
    await expect(list).toHaveCount(2);
    await expect(page.getByTestId("music-type-filter-all")).toContainText("(2)");
    await page.getByTestId("music-type-filter-end").click();
    await expect(list).toHaveCount(1);
    await expect(list.first()).toContainText("Sing Along - FA FA FA");
    await expect(list.first().getByTestId("music-type")).toHaveText("End");
    await page.getByTestId("music-type-filter-start").click();
    await expect(page.getByTestId("music-shortlist-empty")).toContainText("No shortlisted sounds with this type");
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("Play opens YouTube's player (no download anywhere) and Escape closes it", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page, { chart: true });
    await page.getByTestId("music-play-lk0001").click();
    const embed = page.getByTestId("music-embed");
    await expect(embed).toBeVisible();
    await expect(embed).toHaveAttribute("src", /^https:\/\/www\.youtube\.com\/embed\/lk0001\?/);
    await expect(page.getByTestId("music-dialog-name")).toHaveText("Sing Along - FA FA FA");
    await expect(page.getByRole("dialog").getByText(/download/i)).toHaveCount(0);
    await expect(page.getByRole("dialog").getByRole("link", { name: /Open on YouTube/ })).toHaveAttribute("href", "https://www.youtube.com/watch?v=lk0001");
    await page.keyboard.press("Escape");
    await expect(embed).toHaveCount(0);
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("Copy name puts Song - Artist on the clipboard", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const state = await mock(page);
    await openMusic(page, { chart: true });
    await page.getByTestId("music-card-lk0001").getByTestId("music-copy").click();
    await expect(page.getByTestId("music-card-lk0001").getByTestId("music-copy")).toHaveText(/Copied/);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Sing Along - FA FA FA");
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("Shortlist a song, see it under Shortlist > Music, then remove it with a confirm", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page, { chart: true });
    await page.getByTestId("music-card-lk0002").getByTestId("music-shortlist").click();
    await expect(page.getByTestId("music-card-lk0002").getByTestId("music-shortlisted")).toBeDisabled();
    expect(state.posts.shortlist).toEqual(["lk0002"]);
    // the Shortlist tab badge counts it
    await expect(page.getByRole("tab", { name: /Shortlist/ })).toContainText("1");

    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("shortlist-kind-tabs")).toBeVisible();
    await page.getByTestId("shortlist-kind-music").click();
    const list = page.getByTestId("music-shortlist-grid").getByRole("listitem");
    await expect(list).toHaveCount(1);
    await expect(list.first()).toContainText("Angara Natum - Dinuli Damsandi");

    await list.first().getByTestId("music-unshortlist").click();
    await expect(page.getByRole("dialog", { name: /Remove song from Shortlist/ })).toBeVisible();
    await page.getByTestId("music-confirm-remove").click();
    await expect(page.getByTestId("music-shortlist-empty")).toBeVisible();
    expect(state.posts.remove).toEqual(["lk0002"]);
    expect(state.songs.find((s) => s.video_id === "lk0002")).toBeTruthy(); // the row is never deleted
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("Shortlist opens on Reels (unchanged) and the sub-tabs switch", async ({ page }) => {
    const state = await mock(page, { musicShortlisted: 0 });
    await page.goto("/trends");
    await page.getByRole("tab", { name: /^Shortlist/ }).click();
    await expect(page.getByTestId("shortlist-kind-reels")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("shortlist-kind-music")).toHaveAttribute("aria-selected", "false");
    await page.getByTestId("shortlist-kind-music").click();
    await expect(page.getByTestId("music-shortlist-empty")).toBeVisible();
    await page.getByTestId("shortlist-kind-reels").click();
    await expect(page.getByTestId("trends-platform-tabs")).toBeVisible();
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("stale or empty music asks for one refresh and shows it refreshing", async ({ page }) => {
    const state = await mock(page, { songs: [] });
    await openMusic(page);
    await expect(page.getByTestId("music-refresh")).toBeDisabled();
    await expect(page.getByTestId("music-updated")).toHaveText(/Refreshing/);
    expect(state.posts.refresh).toBe(1);
    await page.waitForTimeout(500);
    expect(state.posts.refresh, "no refresh loop").toBe(1);
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("fresh music does not refresh by itself", async ({ page }) => {
    const state = await mock(page);
    await openMusic(page);
    await expect(page.getByTestId("music-updated")).toHaveText(/Updated 1 h ago/);
    await page.waitForTimeout(400);
    expect(state.posts.refresh).toBe(0);
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });

  test("a failed load shows a calm error with Retry", async ({ page }) => {
    const state = await mock(page, { musicStatus: 500 });
    await page.goto("/trends");
    await page.getByRole("tab", { name: /Latest Music/ }).click();
    await expect(page.getByTestId("music-error")).toContainText("Could not load the music");
    await expect(page.getByTestId("music-error").getByRole("button", { name: "Retry" })).toBeVisible();
    // only the expected 500 may be in the failures
    expect(state.failures.filter((f) => !/http 500: .*\/api\/trends\/music/.test(f) && !/Failed to load resource/.test(f))).toEqual([]);
  });

  test("a refresh that failed says so in one sentence", async ({ page }) => {
    const state = await mock(page, { run: { id: "r0", status: "error", error_msg: "YouTube is not configured. Add the API key in Settings.", started_at: iso(0.1), finished_at: iso(0.1) } });
    await openMusic(page);
    await expect(page.getByTestId("music-run-problem")).toContainText("YouTube is not configured");
    expect(state.failures, state.failures.join("\n")).toEqual([]);
  });
});

for (const size of WIDTHS) {
  test.describe(`Latest Music layout ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("music list, player and shortlist have no overflow", async ({ page }) => {
      const state = await mock(page, { songs: SONGS().map((s) => (s.video_id === "lk0001" ? { ...s, status: "shortlisted", shortlisted_at: iso(1) } : s)), musicShortlisted: 1 });
      await openMusic(page);
      await expect(page.getByTestId("music-grid")).toBeVisible();
      await noHorizontalOverflow(page, "reel sounds list");
      await shot(page, `music-reels-${size.name}`);
      await page.getByTestId("music-play-tiktok-sound:777").click();
      await expect(page.getByTestId("music-reel-embed")).toBeVisible();
      await noHorizontalOverflow(page, "reel player");
      await shot(page, `player-reel-${size.name}`);
      await page.keyboard.press("Escape");

      await page.getByTestId("music-source-chart").click();
      await noHorizontalOverflow(page, "chart list");
      await shot(page, `music-chart-${size.name}`);

      await page.getByTestId("music-play-lk0003").click();
      await expect(page.getByTestId("music-embed")).toBeVisible();
      await noHorizontalOverflow(page, "player");
      const box = await page.getByRole("dialog").boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width + 1);
      await shot(page, `player-${size.name}`);
      await page.keyboard.press("Escape");

      await page.getByRole("tab", { name: /^Shortlist/ }).click();
      await page.getByTestId("shortlist-kind-music").click();
      await expect(page.getByTestId("music-shortlist-grid")).toBeVisible();
      await noHorizontalOverflow(page, "music shortlist");
      await shot(page, `shortlist-music-${size.name}`);
      expect(state.failures, state.failures.join("\n")).toEqual([]);
    });
  });
}
