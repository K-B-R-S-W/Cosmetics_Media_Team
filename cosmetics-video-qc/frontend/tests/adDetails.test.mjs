import test from "node:test";
import assert from "node:assert/strict";

import {
  NOT_PROVIDED_FOR_LK,
  adCallToAction,
  adStatTiles,
  adTechnicalRows,
  adWhere,
  platformChips,
  adImages,
  adPreview,
  isVideoUrl,
  adVideos,
  buildAdDetails,
  isUrlValue,
  metaAdLibraryUrl,
  truncateUrl,
  compactNumber,
  exactNumber,
  formatDuration,
  retentionPercent,
  retentionWidth,
  decodeObjective,
  decodeIndustry,
  decodeLanguage,
  tiktokSourceLabel,
  tiktokStatusLabel,
  tiktokFootnote,
  tiktokMatchNote,
  tiktokFirstSeen,
  tiktokStatTiles,
  tiktokEngagement,
  tiktokPerformance,
  tiktokRetention,
  tiktokObjectiveIndustry,
  tiktokWhere,
  tiktokLinks,
  tiktokTechnicalRows,
  tiktokCardStats,
  googleSourceLabel,
  googleFormatLabel,
  googleStatusLabel,
  googleFootnote,
  googleTechnicalRows,
  googleDaysShown,
  googleKeyFacts,
  withoutRawDuplicates,
} from "../src/lib/adDetails.js";

const RAW = {
  adArchiveId: "1724242532471804",
  pageId: "108165224909036",
  pageName: "ORION XO Exclusive",
  publisherPlatform: ["FACEBOOK", "INSTAGRAM"],
  collationCount: 2,
  collationId: "123",
  gatedType: "NONE",
  hideDataStatus: "NONE",
  containsSensitiveContent: false,
  containsDigitalCreatedMedia: false,
  isAaaEligible: true,
  impressionsWithIndex: { impressionsIndex: 3, impressionsText: null },
  targetedOrReachedCountries: null,
  snapshot: {
    body: { text: "Glow serum" },
    title: "Weekend offer",
    caption: "15% off",
    ctaText: "Shop now",
    ctaType: "SHOP_NOW",
    displayFormat: "IMAGE",
    linkUrl: "https://cosmetics.lk/serum",
    linkDescription: "Buy now",
    pageLikeCount: 682499,
    pageCategories: ["Health/beauty"],
    images: [{ originalImageUrl: "https://img.example/a.jpg" }],
    videos: [],
  },
  pageInfo: {
    page: { id: "108165224909036", name: "ORION XO Exclusive" },
    adLibraryPageInfo: { pageInfo: { hiddenAds: 4 } },
    adLibrarySystemStatus: { systemStatus: "ACTIVE" },
  },
};

const AD = {
  adArchiveId: "1724242532471804",
  isActive: true,
  startDate: "2026-10-31",
  endDate: "2026-11-04",
  daysRunning: 4,
  publisherPlatforms: ["facebook", "instagram"],
  countryCaptured: "LK",
};

test("the library link is built from the ad id", () => {
  assert.equal(metaAdLibraryUrl("1724242532471804"),
    "https://www.facebook.com/ads/library/?id=1724242532471804");
  assert.equal(metaAdLibraryUrl(""), null);
});

test("every non-empty field is grouped and empty ones are dropped", () => {
  const details = buildAdDetails(RAW, AD);
  const titles = details.groups.map((group) => group.title);
  assert.deepEqual(titles, ["Who", "When", "Where it runs", "Creative", "Meta labels"]);
  const flat = details.groups.flatMap((group) => group.fields.map((field) => field.label));
  for (const label of ["Page", "Page likes", "Start", "Running", "Platforms", "Title", "Landing link", "Gated type"]) {
    assert.ok(flat.includes(label), `${label} should be shown`);
  }
  // "Countries" is NULL in the payload, so it is not rendered as an empty row.
  assert.ok(!flat.includes("Countries"));
  // Images are a gallery, not a URL row; a video row only appears when there is one.
  assert.ok(!flat.includes("Images"));
  assert.ok(!flat.includes("Video"));
});

test("an active ad shows Last shown, an inactive one shows End", () => {
  const active = buildAdDetails(RAW, { ...AD, isActive: true, endDate: "2026-11-04" });
  const whenActive = active.groups.find((group) => group.title === "When");
  assert.deepEqual(whenActive.fields.map((field) => field.label), ["Start", "Last shown", "Running", "Status"]);
  assert.equal(whenActive.fields.find((field) => field.label === "Last shown").value, "2026-11-04");

  const stopped = buildAdDetails(RAW, { ...AD, isActive: false, endDate: "2026-11-02" });
  const whenStopped = stopped.groups.find((group) => group.title === "When");
  assert.deepEqual(whenStopped.fields.map((field) => field.label), ["Start", "End", "Running", "Status"]);
  assert.equal(stopped.isActive, false);
});

test("long URLs are truncated for display and the full value is kept", () => {
  const long = "https://cosmetics.lk/products/serum?utm_source=facebook&utm_medium=paid&utm_campaign=november-glow-sale";
  const short = truncateUrl(long);
  assert.ok(short.length <= 56, `expected <= 56 chars, got ${short.length}`);
  assert.ok(short.includes("…"));
  assert.ok(short.startsWith("https://cosmetics.lk/"));
  assert.equal(truncateUrl("https://cosmetics.lk/serum"), "https://cosmetics.lk/serum");
  assert.equal(truncateUrl(""), "");
  assert.equal(isUrlValue(long), true);
  assert.equal(isUrlValue("Glow serum"), false);
});

test("the landing link is marked as a URL so the dialog offers copy and open", () => {
  const details = buildAdDetails(RAW, AD);
  const creative = details.groups.find((group) => group.title === "Creative");
  const landing = creative.fields.find((field) => field.label === "Landing link");
  assert.equal(landing.kind, "url");
});

test("the image gallery and the video links come from the payload", () => {
  const raw = {
    ...RAW,
    snapshot: {
      ...RAW.snapshot,
      images: [{ originalImageUrl: "https://img.example/a.jpg" }, { originalImageUrl: "https://img.example/b.jpg" }],
      videos: [{ videoHdUrl: "https://vid.example/a.mp4", videoSdUrl: "https://vid.example/a-sd.mp4" }],
    },
  };
  assert.deepEqual(adImages(raw), ["https://img.example/a.jpg", "https://img.example/b.jpg"]);
  assert.deepEqual(adVideos(raw), ["https://vid.example/a.mp4"]);
  const details = buildAdDetails(raw, AD);
  assert.equal(details.images.length, 2);
  const creative = details.groups.find((group) => group.title === "Creative");
  assert.ok(creative.fields.some((field) => field.label === "Video" && field.kind === "url"));
});

test("the gaps are listed once, not hidden", () => {
  const details = buildAdDetails(RAW, AD);
  assert.deepEqual(details.notProvided, [...NOT_PROVIDED_FOR_LK]);
  assert.ok(details.notProvided.includes("spend"));
  assert.ok(details.notProvided.includes("impressions"));
});

// ---------------------------------------------------------------- P4.2 STEP 2 ---

const MP4 = "https://video.xx.fbcdn.net/v/t42.1790-2/abc_n.mp4?efg=eyJ2IjoxfQ";

test("a video URL is recognised and never listed as an image", () => {
  assert.equal(isVideoUrl(MP4), true);
  assert.equal(isVideoUrl("https://scontent.xx.fbcdn.net/v/t39/poster.jpg"), false);
  assert.equal(isVideoUrl(""), false);
  const preview = adPreview({}, { creativeUrls: [MP4] });
  assert.deepEqual(preview.imageUrls, []);
  assert.deepEqual(preview.videoUrls, [MP4]);
  assert.equal(preview.kind, "video");
  assert.equal(preview.posterUrl, null);
});

test("a video ad uses videoPreviewImageUrl as its poster", () => {
  const raw = {
    snapshot: {
      videos: [{ videoHdUrl: MP4, videoPreviewImageUrl: "https://scontent.xx.fbcdn.net/v/poster.jpg" }],
    },
  };
  const preview = adPreview(raw, { creativeUrls: [MP4] });
  assert.equal(preview.kind, "video");
  assert.equal(preview.posterUrl, "https://scontent.xx.fbcdn.net/v/poster.jpg");
  assert.deepEqual(preview.imageUrls, ["https://scontent.xx.fbcdn.net/v/poster.jpg"]);
  assert.deepEqual(preview.videoUrls, [MP4]);
  // adImages (the dialog gallery) must not contain the MP4 either.
  assert.deepEqual(adImages(raw, { creativeUrls: [MP4] }), ["https://scontent.xx.fbcdn.net/v/poster.jpg"]);
});

test("a carousel ad reports every card image", () => {
  const raw = {
    snapshot: {
      cards: [
        { resizedImageUrl: "https://scontent.xx.fbcdn.net/v/card1.jpg" },
        { originalImageUrl: "https://scontent.xx.fbcdn.net/v/card2.jpg" },
      ],
    },
  };
  const preview = adPreview(raw, {});
  assert.equal(preview.kind, "carousel");
  assert.equal(preview.imageUrls.length, 2);
  assert.equal(preview.posterUrl, "https://scontent.xx.fbcdn.net/v/card1.jpg");
});

test("the cached poster wins over the live Meta URL", () => {
  const raw = {
    snapshot: { videos: [{ videoHdUrl: MP4, videoPreviewImageUrl: "https://scontent.xx.fbcdn.net/v/live.jpg" }] },
  };
  const preview = adPreview(raw, {
    creativeUrls: [MP4],
    previewCacheUrl: "https://bucket.t3.storage.dev/competitor-ads/previews/abc.jpg?X-Amz-Signature=1",
  });
  assert.equal(
    preview.posterUrl,
    "https://bucket.t3.storage.dev/competitor-ads/previews/abc.jpg?X-Amz-Signature=1",
  );
  assert.equal(preview.kind, "video");
});

test("an ad with no media at all is kind none", () => {
  const preview = adPreview({}, {});
  assert.deepEqual(preview, { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] });
});

test("a resizedImageUrl on the item itself is still an image", () => {


  const preview = adPreview({ resizedImageUrl: "https://scontent.xx.fbcdn.net/v/r.jpg" }, {});
  assert.equal(preview.kind, "image");
  assert.equal(preview.posterUrl, "https://scontent.xx.fbcdn.net/v/r.jpg");
});

test("buildAdDetails carries the same preview object for the dialog", () => {
  const raw = { snapshot: { videos: [{ videoHdUrl: MP4, videoPreviewImageUrl: "https://scontent.xx.fbcdn.net/v/p.jpg" }] } };
  const details = buildAdDetails(raw, { creativeUrls: [MP4], isActive: true });
  assert.equal(details.preview.kind, "video");
  assert.equal(details.preview.posterUrl, "https://scontent.xx.fbcdn.net/v/p.jpg");
  assert.equal(details.images.includes(MP4), false);
});


test("an empty payload still returns a usable shape", () => {
  const details = buildAdDetails({}, { adArchiveId: "1" });
  // Only the derived status and the ad id survive; no payload field is invented.
  assert.deepEqual(details.groups.map((group) => group.title), ["When", "Meta labels"]);
  const labels = details.groups.flatMap((group) => group.fields.map((field) => field.label));
  assert.deepEqual(labels, ["Status", "Ad archive id"]);
  assert.equal(details.adLibraryUrl, "https://www.facebook.com/ads/library/?id=1");
});


// ------------------------------------------------ P4.2 STEP 4 (dialog) ---

test("the header shows one chip per platform, capitalised and de-duplicated", () => {
  assert.deepEqual(platformChips(["facebook", "instagram", "Threads", "whatsapp", "facebook"]), [
    { key: "facebook", label: "Facebook" },
    { key: "instagram", label: "Instagram" },
    { key: "threads", label: "Threads" },
    { key: "whatsapp", label: "WhatsApp" },
  ]);
  assert.deepEqual(platformChips([]), []);
});

test("the stat tiles hide a missing value instead of showing 0 or undefined", () => {
  assert.deepEqual(adStatTiles({ startDate: "2026-09-08", daysRunning: 58, isActive: true }), [
    { label: "Started", value: "2026-09-08" },
    { label: "Running", value: "58 days" },
  ]);
  assert.deepEqual(adStatTiles({}), []);
  assert.deepEqual(adStatTiles({ daysRunning: null, variants: null, startDate: null }), []);
  assert.equal(adStatTiles({ endDate: "2026-11-04", isActive: true })[0].label, "Last shown");
  assert.equal(adStatTiles({ endDate: "2026-11-04", isActive: false })[0].label, "End");
  assert.deepEqual(adStatTiles({ variants: 3 }), [{ label: "Variants", value: "3" }]);
});

test("technical details pick the Meta rows out of the groups", () => {
  const details = buildAdDetails(
    { adArchiveId: "2001", pageId: "778899", snapshot: { pageLikeCount: 682498 } },
    { adArchiveId: "2001", isActive: true },
  );
  const labels = adTechnicalRows(details).map((row) => row.label);
  assert.ok(labels.includes("Ad archive id"));
  assert.ok(labels.includes("Page id"));
  assert.ok(labels.includes("Page likes"));
  assert.equal(labels.includes("CTA"), false);
  assert.equal(labels.includes("Start"), false);
});

test("where it runs and the call to action come from the built groups", () => {
  const details = buildAdDetails(
    { snapshot: { linkUrl: "https://cosmetics.lk/x", ctaType: "SHOP_NOW" } },
    { adText: "hello", isActive: true, publisherPlatforms: ["facebook"], countryCaptured: "LK" },
  );
  const where = adWhere(details).map((row) => row.label);
  assert.ok(where.includes("Platforms"));
  assert.ok(where.includes("Country captured"));
  const cta = adCallToAction({ ctaText: "SHOP_NOW" }, details);
  assert.equal(cta.cta, "SHOP_NOW");
  assert.equal(cta.landingUrl, "https://cosmetics.lk/x");
});

// ---------------------------------------------------------------- P5.1 TikTok ---

const TIKTOK_AD = {
  id: "tt-top",
  platform: "tiktok",
  source: "tiktok_creative_center",
  adArchiveId: "7599993209763168272",
  startDate: "2026-11-05",
  capturedAt: "2026-11-05T19:45:19Z",
  lastSeenAt: "2026-11-09T10:00:00Z",
  budgetTier: "Medium",
  adDetailUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209763168272/pc/en",
  tiktok: {
    metrics: {
      likes: 2314,
      comments: 6,
      shares: 8,
      ctr_rank: 7,
      ctr_top_percent: 68,
      reach_rank: 5,
      likes_rank: 5,
      budget_level: "Medium",
      retention_2s: 0.1675,
      retention_6s: 0.0746,
      retention_end: 0.0513,
      countries_count: 1,
      tiktok_ad_id: "7599993209763168272",
      match_method: "landing domain janet.lk",
      preview_cache_key: "competitor-ads/previews/x.jpg",
      preview_source_url: "https://p16-sign.tiktokcdn.com/cover.jpg",
    },
    raw: {
      durationSeconds: 10.167,
      landingPageUrl: "https://janet.lk/search?q=FACIAL+KIT",
      landingDomain: "janet.lk",
      countries: ["LK"],
      countryCode: "LK",
      objective: "Video Views",
      objectives: ["Video Views", "Conversions"],
      industry: "Skincare",
      industryId: "14103000000",
      industryGroup: "Beauty & Personal Care",
      adLanguage: "si",
      period: 180,
      rank: 5,
      rankedAmong: 8,
      sortBy: "for_you",
      source: "Others",
      view2sRateRank: 7,
      view6sRateRank: 7,
      width: 576,
      height: 1024,
      videoUrl720p: "https://v16m-default.tiktokcdn.com/49c8/video/tos/alisg/clip.mp4",
      retentionCurve: [{ second: 0, value: 1 }, { second: 1, value: 0.2866 }],
      hasVoiceOver: false,
      isSearchAd: false,
      isSparkAd: true,
      scrapedAt: "2026-11-05T19:45:19Z",
      searchQuery: "Janet",
      cvrRank: 7,
      coverUrl: "https://p16-sign.tiktokcdn.com/cover.jpg",
      brandName: null,
      music: null,
    },
    firstSeen: "2026-11-05T19:45:19Z",
    lastSeen: "2026-11-09T10:00:00Z",
    source: "tiktok_creative_center",
    matchMethod: "landing domain janet.lk",
    countryCaptured: "LK",
    countries: ["LK"],
    landingUrl: "https://janet.lk/search?q=FACIAL+KIT",
    landingDomain: "janet.lk",
    postUrl: null,
    creativeCenterUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209763168272/pc/en",
    durationSeconds: 10.167,
    objective: "Video Views",
    objectives: ["Video Views", "Conversions"],
    industry: "Skincare",
    industryId: "14103000000",
    industryGroup: "Beauty & Personal Care",
    adLanguage: "si",
    budgetLevel: "Medium",
    brandName: null,
    music: null,
    coverUrl: "https://p16-sign.tiktokcdn.com/cover.jpg",
    videoUrls: ["https://v16m-default.tiktokcdn.com/49c8/video/tos/alisg/clip.mp4"],
  },
};

const BOOSTED_AD = {
  ...TIKTOK_AD,
  id: "tt-boosted",
  source: "tiktok_spark",
  startDate: "2026-10-28",
  adArchiveId: "7702032852698926343",
  adDetailUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
  tiktok: {
    ...TIKTOK_AD.tiktok,
    metrics: {
      likes: 11307,
      comments: 19,
      shares: 654,
      views: 733211,
      saves: 4095,
      downloads: 73,
      region: "LK",
      music: "original sound - blushme.lk",
      match_method: "Adyntel resolved @blushme.lk",
    },
    raw: {
      aweme_id: "7702032852698926343",
      is_ad: true,
      desc: "Blackheads, be gone!",
      posted_at: 1793173410,
      region: "LK",
      url: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
      stats: { play_count: 733211, digg_count: 11307 },
      music: { title: "original sound - blushme.lk" },
    },
    firstSeen: "2026-11-05T19:45:19Z",
    matchMethod: "Adyntel resolved @blushme.lk",
    countries: [],
    region: "LK",
    landingUrl: null,
    landingDomain: null,
    postUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
    creativeCenterUrl: null,
    durationSeconds: null,
    objective: null,
    objectives: [],
    industry: null,
    industryId: null,
    industryGroup: null,
    adLanguage: null,
    budgetLevel: null,
    music: "original sound - blushme.lk",
    coverUrl: null,
    videoUrls: [],
  },
};

test("P5.1 compact numbers, exact numbers and durations", () => {
  assert.equal(compactNumber(2314), "2.3K");
  assert.equal(compactNumber(11307), "11.3K");
  assert.equal(compactNumber(733211), "733.2K");
  assert.equal(compactNumber(1200000), "1.2M");
  assert.equal(compactNumber(0), "0");
  assert.equal(compactNumber(null), null);
  assert.equal(compactNumber(-1), null);
  assert.equal(exactNumber(2314), "2,314");
  assert.equal(exactNumber(0), "0");
  assert.equal(exactNumber(null), null);
  assert.equal(formatDuration(10.167), "0:10");
  assert.equal(formatDuration(55.38), "0:55");
  assert.equal(formatDuration(null), null);
});

test("P5.1 retention accepts the stored 0-1 values and 0-100 values", () => {
  assert.equal(retentionPercent(0.1675), "16.8%");
  assert.equal(retentionPercent(16.75), "16.8%");
  assert.equal(retentionPercent(0), "0%");
  assert.equal(retentionPercent(1), "100%");
  assert.equal(retentionPercent(null), null);
  assert.equal(retentionPercent(150), null);
  assert.equal(retentionWidth(0.1675), 16.75);
  assert.equal(retentionWidth(16.75), 16.75);
});

test("P5.1 objective, industry and language decode with a raw fallback", () => {
  assert.equal(decodeObjective("campaign_objective_traffic"), "Traffic");
  assert.equal(decodeObjective("Video Views"), "Video Views");
  assert.equal(decodeObjective("weird_code"), "weird_code");
  assert.equal(decodeIndustry("label_14103000000"), "Skincare");
  assert.equal(decodeIndustry(null, "14103000000"), "Skincare");
  assert.equal(decodeIndustry("Skincare"), "Skincare");
  assert.equal(decodeIndustry("weird"), "weird");
  assert.equal(decodeLanguage("si"), "Sinhala");
  assert.equal(decodeLanguage("en"), "English");
  assert.equal(decodeLanguage(null), null);
});

test("P5.1 source, status, footnote and match note are honest", () => {
  assert.equal(tiktokSourceLabel("tiktok_creative_center"), "TikTok top ad");
  assert.equal(tiktokSourceLabel("tiktok_spark"), "TikTok boosted post");
  assert.equal(tiktokStatusLabel("tiktok_creative_center"), "Ranked top ad");
  assert.equal(tiktokStatusLabel("tiktok_spark"), "Boosted post");
  assert.equal(tiktokFootnote(), "TikTok does not publish spend, reach or audience size for Sri Lanka.");
  assert.equal(tiktokMatchNote("landing domain janet.lk"), "Matched by landing domain (janet.lk)");
  assert.equal(tiktokMatchNote("Adyntel resolved @blushme.lk"), "Matched by TikTok handle (@blushme.lk)");
  assert.equal(tiktokMatchNote("brand name Janet (LK)"), "Matched by brand name (Janet (LK))");
  assert.equal(tiktokMatchNote("caption @janet mention"), "Matched by @mention");
});

test("P5.1 First seen is the capture date for a top ad and the posted date for a boosted post", () => {
  assert.deepEqual(tiktokFirstSeen(TIKTOK_AD), { label: "First seen", value: "5 Nov 2026" });
  assert.deepEqual(tiktokFirstSeen(BOOSTED_AD), { label: "First seen", value: "28 Oct 2026" });
  assert.deepEqual(tiktokStatTiles(TIKTOK_AD), [{ label: "First seen", value: "5 Nov 2026" }]);
  assert.equal(JSON.stringify(tiktokStatTiles(TIKTOK_AD)).includes("0 days"), false);
});

test("P5.1 engagement shows only values that exist, including a real zero", () => {
  const top = tiktokEngagement(TIKTOK_AD);
  assert.deepEqual(top.map((item) => [item.label, item.value]), [
    ["Likes", "2.3K"], ["Comments", "6"], ["Shares", "8"],
  ]);
  assert.equal(top[0].exact, "2,314");
  assert.equal(top.some((item) => item.label === "Plays"), false);

  const boosted = tiktokEngagement(BOOSTED_AD);
  assert.deepEqual(boosted.map((item) => [item.label, item.value]), [
    ["Likes", "11.3K"], ["Comments", "19"], ["Shares", "654"], ["Plays", "733.2K"],
  ]);

  const zero = tiktokEngagement({ tiktok: { metrics: { likes: 0 } } });
  assert.deepEqual(zero.map((item) => [item.label, item.value]), [["Likes", "0"]]);
});

test("P5.1 performance carries CTR top percent, raw rank and budget tier", () => {
  const performance = tiktokPerformance(TIKTOK_AD);
  assert.deepEqual(performance.ctr, { topPercent: 68, rank: 7 });
  assert.equal(performance.likesRank, 5);
  assert.equal(performance.budgetLevel, "Medium");
  assert.deepEqual(tiktokPerformance({}), { ctr: null, likesRank: null, budgetLevel: null });
});

test("P5.1 retention bars use the stored values and hide when absent", () => {
  const bars = tiktokRetention(TIKTOK_AD);
  assert.deepEqual(bars.map((bar) => [bar.label, bar.percent]), [
    ["Still watching at 2s", "16.8%"],
    ["Still watching at 6s", "7.5%"],
    ["Still watching at the end", "5.1%"],
  ]);
  assert.deepEqual(tiktokRetention({}), []);
});

test("P5.1 objective and industry pills", () => {
  const pills = tiktokObjectiveIndustry(TIKTOK_AD);
  assert.equal(pills.objective.label, "Video Views");
  assert.equal(pills.industry.label, "Skincare");
  assert.deepEqual(pills.objectives, ["Video Views", "Conversions"]);
  assert.deepEqual(tiktokObjectiveIndustry({}), { objective: null, industry: null, objectives: [] });
});

test("P5.1 where it runs shows the countries, never the word tiktok", () => {
  assert.deepEqual(tiktokWhere(TIKTOK_AD), [{ label: "Countries", value: "LK" }]);
  assert.deepEqual(tiktokWhere(BOOSTED_AD), [{ label: "Region", value: "LK" }]);
  assert.deepEqual(tiktokWhere({}), []);
});

test("P5.1 links use the stored landing, post and Creative Center URLs", () => {
  const top = tiktokLinks(TIKTOK_AD);
  assert.equal(top.landingUrl, "https://janet.lk/search?q=FACIAL+KIT");
  assert.equal(top.creativeCenterUrl, TIKTOK_AD.adDetailUrl);
  assert.equal(top.postUrl, null);

  const boosted = tiktokLinks(BOOSTED_AD);
  assert.equal(boosted.postUrl, BOOSTED_AD.adDetailUrl);
  assert.equal(boosted.creativeCenterUrl, null);
});

test("P5.1 technical rows reach every non-empty stored field and skip empty ones", () => {
  const rows = tiktokTechnicalRows(TIKTOK_AD);
  const labels = rows.map((row) => row.label);
  for (const label of [
    "Ad id", "First seen", "Last seen", "Source", "Match method", "Region", "Countries",
    "Video quality", "Cover URL host", "Landing page", "Duration", "Ad language",
    "Budget tier", "Objective", "Objectives", "Industry", "Industry ID", "Industry group",
    "Rank", "Ranked among", "Period (days)", "Sort by", "CVR rank", "Retention curve",
    "Preview cache key", "Reach rank", "Countries count", "Width", "Height",
    "2s view rate rank", "6s view rate rank", "Has voice over", "Is search ad",
    "Is Spark ad (raw)", "Scraped at", "Search query", "Video URL (720p)", "Cover URL",
  ]) {
    assert.ok(labels.includes(label), `${label} should be reachable in Technical details`);
  }
  assert.equal(labels.includes("Brand name (TikTok)"), false);
  assert.equal(labels.includes("Music"), false);

  const long = rows.find((row) => row.label === "Retention curve");
  assert.equal(long.copy, true);
  assert.ok(long.full.includes("second"));
});

test("P5.1 the card stats line only includes present values", () => {
  assert.deepEqual(tiktokCardStats(TIKTOK_AD).map((stat) => [stat.key, stat.value]), [
    ["likes", "2.3K"], ["comments", "6"], ["shares", "8"], ["ctr", "Top 68% CTR"],
  ]);
  assert.deepEqual(tiktokCardStats({ tiktok: { metrics: { likes: 0 } } }).map((stat) => [stat.key, stat.value]), [
    ["likes", "0"],
  ]);
  assert.deepEqual(tiktokCardStats({}), []);
});

// ---------------------------------------------------------------- P8 Google ---

const GOOGLE_AD = {
  platform: "google",
  source: "google_ads_transparency",
  adArchiveId: "CR10244899032904237057",
  adFormat: "video",
  surface: "youtube",
  headline: "Visit Our Store",
  description: "Premium Ayurveda beauty",
  landingUrl: "https://spaceylon.com/festive",
  adDetailUrl: "https://adstransparency.google.com/advertiser/AR1/creative/CR1?region=LK",
  youtubeVideoId: "8fU7PxWSE3I",
  youtubeDurationSeconds: 17,
  imageUrls: ["https://i.ytimg.com/vi/8fU7PxWSE3I/hqdefault.jpg"],
  advertiserId: "AR1",
  advertiserName: "Spa Ceylon Ayurveda (PVT) Ltd",
  regions: ["LK"],
  firstShown: "2025-02-18",
  lastShown: "2026-11-09",
  variationsCount: 4,
  matchMethod: "landing_domain=spaceylon.com",
  google: {
    metrics: {
      days_shown: 599,
      is_verified: true,
      preview_url: "https://displayads-formats.googleusercontent.com/preview.js",
      preview_cache_key: "competitor-posts/previews/google.jpg",
    },
    raw: {
      advertiserId: "AR1",
      advertiserName: "Spa Ceylon Ayurveda (PVT) Ltd",
      creativeId: "CR10244899032904237057",
      adFormat: "Video",
      firstShown: "2025-02-18",
      lastShown: "2026-11-09",
      daysShown: 599,
      landingDomain: "spaceylon.com",
      adUrl: "https://adstransparency.google.com/advertiser/AR1/creative/CR1?region=LK",
      headline: "Visit Our Store",
      body: "Premium Ayurveda beauty",
      callToAction: null,
      destinationUrl: null,
      mediaUrls: [],
      imageUrl: null,
      platform: "YOUTUBE",
      region: "LK",
      shownCountries: ["LK"],
      isVerified: true,
      previewUrl: "https://displayads-formats.googleusercontent.com/preview.js",
      impressionsMin: null,
      impressionsMax: null,
      variationsCount: 4,
      video_detail: { videoUrl: "https://www.youtube.com/watch?v=8fU7PxWSE3I", videoDuration: "0:17" },
    },
  },
};

test("P8 Google labels, format, status and footnote", () => {
  assert.equal(googleSourceLabel({ surface: "search" }), "Google Search ad");
  assert.equal(googleSourceLabel({ surface: "display" }), "Google Display ad");
  assert.equal(googleSourceLabel({ surface: "youtube" }), "YouTube ad");
  assert.equal(googleSourceLabel({ adFormat: "video" }), "YouTube ad");
  assert.equal(googleFormatLabel({ adFormat: "text" }), "Text");
  assert.equal(googleFormatLabel({ adFormat: "image" }), "Image");
  assert.equal(googleFormatLabel({ adFormat: "video" }), "Video");
  assert.match(googleStatusLabel({ lastShown: "2026-11-09" }), /^Last shown 9 Nov 2026$/);
  assert.equal(googleStatusLabel({}), "Google ad");
  assert.equal(googleFootnote(), "Google does not publish spend or impressions for Sri Lanka.");
});

test("P8 Google technical rows reach every stored field and skip impressions", () => {
  const rows = googleTechnicalRows(GOOGLE_AD);
  const labels = rows.map((row) => row.label);
  for (const label of [
    "Ad id", "Advertiser id", "Advertiser name", "Headline", "Description", "Format",
    "Surface", "Landing page", "YouTube video id", "YouTube duration (s)", "Image URLs",
    "Regions", "First shown", "Last shown", "Variations", "Match method",
    "Transparency Center", "Days shown", "Verified advertiser", "Preview URL",
    "Platform", "Region", "Shown countries", "Video detail",
  ]) {
    assert.ok(labels.includes(label), `${label} should be in Technical details`);
  }
  assert.equal(labels.some((label) => /impression|spend|reach/i.test(label)), false);
  assert.equal(rows.find((row) => row.label === "Transparency Center").copy, true);
  assert.equal(rows.find((row) => row.label === "Video detail").copy, true);
});

test("P8 Google no-media ad still has a technical row set", () => {
  const rows = googleTechnicalRows({
    adArchiveId: "CR2",
    adFormat: "text",
    surface: "search",
    headline: "Text only",
    description: "No image",
    landingUrl: "https://janet.lk",
    google: { metrics: {}, raw: { creativeId: "CR2", adFormat: "Text", landingDomain: "janet.lk" } },
  });
  assert.ok(rows.some((row) => row.label === "Headline" && row.value === "Text only"));
  assert.ok(rows.some((row) => row.label === "Landing page"));
  assert.equal(rows.some((row) => row.label === "YouTube video id"), false);
});
test("P19 Google days shown uses the stored value, else an inclusive first/last span", () => {
  assert.equal(googleDaysShown({ google: { raw: { daysShown: 7 } } }), 7);
  assert.equal(googleDaysShown({ firstShown: "2026-11-01", lastShown: "2026-11-09" }), 9);
  assert.equal(googleDaysShown({ firstShown: "2026-11-09", lastShown: "2026-11-01" }), null);
  assert.equal(googleDaysShown({}), null);
});

test("P19 Google key facts carry the card/popup essentials", () => {
  const facts = googleKeyFacts({
    firstShown: "2026-11-01",
    lastShown: "2026-11-09",
    surface: "search",
    advertiserName: "Spa Ceylon Ayurveda (PVT) Ltd",
    adFormat: "text",
    google: { raw: { daysShown: 9, landingDomain: "spaceylon.com" } },
  });
  const labels = facts.map((row) => row.label);
  assert.deepEqual(labels, [
    "First shown", "Last shown", "Days shown", "Surface", "Advertiser", "Format", "Landing domain",
  ]);
  assert.equal(facts.find((row) => row.label === "Surface").value, "Google Search ad");
});

test("P19 duplicate (raw) technical labels are hidden", () => {
  const rows = [
    { label: "Headline", value: "A" },
    { label: "Headline (raw)", value: "A" },
    { label: "Surface (raw 2)", value: "search" },
    { label: "Days shown", value: "9" },
  ];
  assert.deepEqual(withoutRawDuplicates(rows).map((row) => row.label), ["Headline", "Days shown"]);
});
