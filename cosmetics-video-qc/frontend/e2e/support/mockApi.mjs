/**
 * P4.2 STEP 0 — network fixtures for the browser.
 *
 * Every /api/** call the competitor pages make is answered here, so the suite needs no
 * live Supabase data, no Apify run and no backend process. The image URLs used by the
 * fixtures are served from /e2e-assets/* (one of them answers 404 on purpose, to model
 * an expired Meta CDN link).
 */
import zlib from "node:zlib";
import { ADS_RESPONSE, CHECK_RESPONSE, HEALTH_RESPONSE, POSTS_RESPONSE } from "./fixtures.mjs";

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

/** A real PNG (so <img> decodes it and the card has a genuine picture to show). */
export function makePng(size = 24, rgb = [196, 154, 108]) {
  const stride = size * 3 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = y * stride + 1 + x * 3;
      raw[offset] = rgb[0];
      raw[offset + 1] = rgb[1];
      raw[offset + 2] = rgb[2];
    }
  }
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const PNG = makePng();

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

export async function installApiMocks(page, overrides = {}) {
  const ads = overrides.ads || ADS_RESPONSE;
  const check = overrides.check || CHECK_RESPONSE;
  const posts = overrides.posts || POSTS_RESPONSE;
  const reports = overrides.reports || { reports: [] };
  const report = overrides.report || null;

  // Images: Playwright tries the handlers in reverse registration order, so the generic
  // asset route goes first and the deliberate 404 wins for its own path.
  await page.route("**/e2e-assets/**", (route) => route.fulfill({
    status: 200,
    contentType: "image/png",
    body: PNG,
  }));
  await page.route("**/e2e-assets/expired-404.png", (route) => route.fulfill({ status: 404, body: "" }));

  await page.route(/\/api\/competitors\/check\/[^/?]+/, (route) => route.fulfill(json({
    run: { id: "run-1", status: "completed", cost_usd: 0.044161, per_competitor_results: [] },
    reportId: null,
  })));
  await page.route(/\/api\/competitors\/reports(\?.*)?$/, (route) => route.fulfill(json(reports)));
  await page.route(/\/api\/competitors\/reports\/[^/?]+$/, (route) => route.fulfill(
    report ? json(report) : json({ error: "Report not found" }, 404),
  ));
  await page.route(/\/api\/competitors\/ads(\?.*)?$/, (route) => {
    // P9: the real route filters server-side by ?platform=, so the fake does too.
    const url = new URL(route.request().url());
    const platform = (url.searchParams.get("platform") || "all").toLowerCase();
    const list = ads.ads || [];
    if (platform === "all" || !list.length) return route.fulfill(json(ads));
    return route.fulfill(json({
      ...ads,
      totalAds: list.filter((item) => String(item.platform || "").toLowerCase() === platform).length,
      ads: list.filter((item) => String(item.platform || "").toLowerCase() === platform),
    }));
  });
  // P29/P31b: the dialog loads the full row on open; serve it from the same fixture.
  await page.route(/\/api\/competitors\/ads\/[^?/]+$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
    const all = ads.ads || [];
    const ad = all.find((item) => String(item.id) === id);
    if (!ad) return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Ad not found" }) });
    const raw = { status: ad.isActive === false ? "Stopped" : "Active", ...(ad.tiktok?.raw || ad.google?.raw || ad.raw || {}) };
    return route.fulfill(json({ ad: { ...ad, raw_json: raw } }));
  });
  await page.route(/\/api\/competitors\/check(\?.*)?$/, (route) => route.fulfill(json(check)));
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
    // The real route filters server-side by ?platform=, so the fake does too.
    const url = new URL(route.request().url());
    const platform = (url.searchParams.get("platform") || "all").toLowerCase();
    if (platform === "all") return route.fulfill(json(posts));
    const filtered = {
      ...posts,
      posts: (posts.posts || []).filter((post) => String(post.platform || "").toLowerCase() === platform),
    };
    return route.fulfill(json(filtered));
  });
  // The Competitors page loads the saved watchlist on mount; an empty one by default.
  await page.route(/\/api\/competitors\/posts\/watch(\?.*)?$/, (route) => route.fulfill(json({ tracked: [], count: 0 })));
  await page.route(/\/api\/health\/detail(\?.*)?$/, (route) => route.fulfill(json(HEALTH_RESPONSE)));
  await page.route(/\/api\/settings(\?.*)?$/, (route) => route.fulfill(json({ competitors: [], keys: {} })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json({ recent: [], stats: {} })));
  await page.route(/\/api\/prediction(\?.*)?$/, (route) => route.fulfill(json({})));
  // The Trends page reads its recent scans on mount. The exact GET shape of
  // src/app/api/trends/scans/route.js: an empty history, no active run and no
  // active source count. A spec that needs a run registers its own route later
  // (Playwright matches in reverse registration order, so it wins).
  await page.route(/\/api\/trends\/scans(\?.*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill(json({ runs: [], active: null, seedCount: 0 }));
  });
}

/**
 * Collect console errors and uncaught page errors so every test can assert none
 * happened (P4.2 STEP 5).
 */
export function watchErrors(page) {
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

export async function assertNoErrors(errors, label = "the page") {
  if (errors.length) {
    throw new Error(`${label} reported ${errors.length} error(s):\n${errors.join("\n")}`);
  }
}
