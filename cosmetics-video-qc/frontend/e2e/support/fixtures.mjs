/**
 * P4.2 STEP 0 — fixtures for the Playwright suite.
 *
 * The payloads mirror what the real API routes return, so the page under test runs its
 * normal code paths with no live Supabase data and no Apify calls. Images are served by
 * mockApi.mjs from /e2e-assets/* so nothing leaves the machine.
 */

export const ASSET = {
  image1: "/e2e-assets/image-1.png",
  image2: "/e2e-assets/image-2.png",
  poster: "/e2e-assets/poster-1.png",
  expired: "/e2e-assets/expired-404.png",
  video: "https://video.xx.fbcdn.net/v/t42.1790-2/e2e-clip.mp4",
};

export const LONG_SINHALA =
  "අලුත් තුර්මරික් ග්ලෝ සීරම් එක දැන් ලංකාවේ සෑම ස්ථානයකම ලබා ගත හැක. "
  + "සමේ දීප්තිය වැඩි කරගන්න, කැළැල් අඩු කරගන්න, ස්වභාවික පෙනුමක් ලබා ගන්න. "
  + "අදම අපගේ වෙබ් අඩවියට පිවිසෙන්න - සීමිත කාලයක් සඳහා විශේෂ වට්ටම්. "
  + "සෑම ඇණවුමක් සමඟම නොමිලේ තෑග්ගක් ලැබේ. දැන්ම ඇණවුම් කරන්න!";

export const LONG_URL =
  "https://www.cosmetics.lk/products/turmeric-glow-serum-festive-launch-limited-edition-with-free-gift-and-island-wide-delivery?utm_source=facebook&utm_medium=paid_social&utm_campaign=festive_2026&utm_content=video_a&ref=adlib";

function detailsFor(name, { isActive = true, adArchiveId = "1001", pageId = "778899", extra = {} } = {}) {
  const who = [
    { label: "Page", value: name },
    { label: "Page id", value: pageId },
    { label: "Page category", value: "Health/Beauty" },
    { label: "Page likes", value: "682498" },
  ];
  const when = [
    { label: "Start", value: "2026-09-08" },
    { label: isActive ? "Last shown" : "End", value: "2026-11-04" },
    { label: "Running", value: "58 days" },
    { label: "Status", value: isActive ? "active" : "stopped" },
  ];
  const where = [
    { label: "Platforms", value: "facebook, instagram" },
    { label: "Countries", value: "LK" },
    { label: "Country captured", value: "LK" },
  ];
  const creative = [
    { label: "Format", value: extra.format || "VIDEO" },
    { label: "CTA", value: "SHOP_NOW" },
    { label: "Landing link", value: extra.landing || LONG_URL, kind: "url" },
  ];
  const meta = [
    { label: "Ad archive id", value: adArchiveId },
    { label: "Collation id", value: "998877" },
    { label: "Gated type", value: "NONE" },
  ];
  return {
    groups: [
      { title: "Who", fields: who },
      { title: "When", fields: when },
      { title: "Where it runs", fields: where },
      { title: "Creative", fields: creative },
      { title: "Meta labels", fields: meta },
    ],
    notProvided: ["spend", "reach", "impressions", "likes", "comments", "shares"],
    adLibraryUrl: `https://www.facebook.com/ads/library/?id=${adArchiveId}`,
  };
}

function ad({
  id, competitor, adArchiveId = "1001", isActive = true, adText, format = "VIDEO",
  preview, startDate = "2026-09-08", endDate = null, daysRunning = 58, variants = null,
  landing = LONG_URL, publisherPlatforms = ["facebook", "instagram"],
}) {
  return {
    id,
    competitor,
    platform: "meta",
    adArchiveId,
    adText,
    adFormat: format,
    ctaText: "SHOP_NOW",
    publisherPlatforms,
    isActive,
    startDate,
    endDate,
    daysRunning,
    variants,
    creativeUrls: preview.kind === "video" ? [ASSET.video] : preview.imageUrls,
    adDetailUrl: `https://www.facebook.com/ads/library/?id=${adArchiveId}`,
    preview,
    details: detailsFor(competitor, { isActive, adArchiveId, extra: { format, landing } }),
  };
}

export const ADS = [
  // 1. image ad with a working image
  ad({
    id: "ad-image", competitor: "Spa Ceylon", adArchiveId: "2001", format: "IMAGE",
    adText: "Turmeric glow serum — festive launch. Shop now at cosmetics.lk.",
    preview: { kind: "image", posterUrl: ASSET.image1, imageUrls: [ASSET.image1], videoUrls: [] },
  }),
  // 2. video ad WITH a poster image
  ad({
    id: "ad-video-poster", competitor: "Spa Ceylon", adArchiveId: "2002",
    adText: "Three-step night routine for glowing skin.",
    preview: { kind: "video", posterUrl: ASSET.poster, imageUrls: [ASSET.poster], videoUrls: [ASSET.video] },
  }),
  // 3. video ad WITHOUT any preview image
  ad({
    id: "ad-video-noposter", competitor: "Janet", adArchiveId: "2003",
    adText: "Night routine bundle — limited stock.",
    preview: { kind: "video", posterUrl: null, imageUrls: [], videoUrls: [ASSET.video] },
  }),
  // 4. image ad whose URL is expired (404)
  ad({
    id: "ad-expired", competitor: "Janet", adArchiveId: "2004", format: "IMAGE",
    adText: "Rice water cleanser restock.",
    preview: { kind: "image", posterUrl: ASSET.expired, imageUrls: [ASSET.expired], videoUrls: [] },
  }),
  // 5. carousel / dco ad with several images
  ad({
    id: "ad-carousel", competitor: "orion xo", adArchiveId: "2005", format: "CAROUSEL",
    adText: "Five shades, one glow. Swipe to find yours.", variants: 3,
    preview: {
      kind: "carousel",
      posterUrl: ASSET.image2,
      imageUrls: [ASSET.image2, ASSET.image1, ASSET.poster],
      videoUrls: [],
    },
  }),
  // 6. inactive (stopped) ad
  ad({
    id: "ad-inactive", competitor: "orion xo", adArchiveId: "2006", isActive: false,
    endDate: "2026-10-01", daysRunning: 24,
    adText: "Avurudu offer ended.",
    preview: { kind: "video", posterUrl: ASSET.poster, imageUrls: [ASSET.poster], videoUrls: [ASSET.video] },
  }),
  // 7. very long Sinhala ad text + very long landing URL
  ad({
    id: "ad-sinhala", competitor: "essential.lk", adArchiveId: "2007", format: "IMAGE",
    adText: LONG_SINHALA,
    preview: { kind: "image", posterUrl: ASSET.image1, imageUrls: [ASSET.image1], videoUrls: [] },
  }),
  ad({
    id: "ad-hibeauty", competitor: "hibeauty.lk", adArchiveId: "2008", format: "IMAGE",
    adText: "New arrivals this week.",
    preview: { kind: "image", posterUrl: ASSET.image2, imageUrls: [ASSET.image2], videoUrls: [] },
  }),
  ad({
    id: "ad-runrabbit", competitor: "runrabbit", adArchiveId: "2009", format: "IMAGE",
    adText: "Free delivery island wide.",
    preview: { kind: "image", posterUrl: ASSET.image1, imageUrls: [ASSET.image1], videoUrls: [] },
  }),
  ad({
    id: "ad-real", competitor: "Real Cosmetics", adArchiveId: "2010", format: "IMAGE",
    adText: "Authentic beauty, real results.",
    preview: { kind: "image", posterUrl: ASSET.image2, imageUrls: [ASSET.image2], videoUrls: [] },
  }),
  ad({
    id: "ad-angel", competitor: "angel beauty", adArchiveId: "2011", format: "IMAGE",
    adText: "Angel beauty week is here.",
    preview: { kind: "image", posterUrl: ASSET.image1, imageUrls: [ASSET.image1], videoUrls: [] },
  }),
  ad({
    id: "ad-liberty", competitor: "libertystore.lk", adArchiveId: "2012", format: "IMAGE",
    adText: "Liberty store new collection.",
    preview: { kind: "image", posterUrl: ASSET.image2, imageUrls: [ASSET.image2], videoUrls: [] },
  }),
  ad({
    id: "ad-blushme", competitor: "Blushme", adArchiveId: "2013", format: "IMAGE",
    adText: "Blush for every skin tone.",
    preview: { kind: "image", posterUrl: ASSET.image1, imageUrls: [ASSET.image1], videoUrls: [] },
  }),
];

export const ADS_RESPONSE = {
  totalAds: ADS.length,
  totalStored: ADS.length,
  platforms: ["meta"],
  ads: ADS,
};

// ---------------------------------------------------------------- P5.1 TikTok ---
// Built from the real stored SilentFlow / Adyntel shapes audited in STEP 0.

const TIKTOK_DETAILS = {
  platform: "tiktok",
  groups: [],
  notProvided: ["spend", "reach", "impressions"],
  adLibraryUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209763168272/pc/en",
};

export const P51_TIKTOK_ADS = [
  {
    id: "tt-full",
    competitor: "Janet",
    platform: "tiktok",
    adArchiveId: "7599993209763168272",
    source: "tiktok_creative_center",
    adText: "Skin එක glow කරගන්න ගෙදරදිම facial එකක් කරගන්න කැමතිද? එහෙනම් මේ Facial Kit එක අදම අරගන්න!",
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-11-05",
    endDate: null,
    daysRunning: 0,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: "Medium",
    creativeUrls: [ASSET.poster],
    adDetailUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209763168272/pc/en",
    capturedAt: "2026-11-05T19:45:19Z",
    lastSeenAt: "2026-11-09T10:00:00Z",
    previewCacheUrl: ASSET.poster,
    preview: { kind: "video", posterUrl: ASSET.poster, imageUrls: [ASSET.poster], videoUrls: [] },
    tiktok: {
      metrics: {
        likes: 2314, comments: 6, shares: 8, ctr_rank: 7, ctr_top_percent: 68,
        reach_rank: 5, likes_rank: 5, budget_level: "Medium",
        retention_2s: 0.1675, retention_6s: 0.0746, retention_end: 0.0513,
        countries_count: 1, tiktok_ad_id: "7599993209763168272",
        match_method: "landing domain janet.lk",
        preview_cache_key: "competitor-ads/previews/7599993209763168272.jpg",
        preview_source_url: ASSET.poster,
      },
      raw: {
        durationSeconds: 10.167, landingPageUrl: "https://janet.lk/search?q=FACIAL+KIT",
        landingDomain: "janet.lk", countries: ["LK"], countryCode: "LK",
        objective: "Video Views", objectives: ["Video Views", "Conversions"],
        industry: "Skincare", industryId: "14103000000", industryGroup: "Beauty & Personal Care",
        adLanguage: "si", period: 180, rank: 5, rankedAmong: 8, sortBy: "for_you",
        source: "Others", view2sRateRank: 7, view6sRateRank: 7, width: 576, height: 1024,
        videoUrl720p: ASSET.video, retentionCurve: [{ second: 0, value: 1 }, { second: 1, value: 0.2866 }],
        hasVoiceOver: false, isSearchAd: false, isSparkAd: true,
        scrapedAt: "2026-11-05T19:45:19Z", searchQuery: "Janet", cvrRank: 7,
        coverUrl: "https://p16-sign.tiktokcdn.com/cover.jpg",
        image_url: "https://p16-sign.tiktokcdn.com/cover.jpg", brandName: null, music: null,
      },
      firstSeen: "2026-11-05T19:45:19Z", lastSeen: "2026-11-09T10:00:00Z",
      source: "tiktok_creative_center", matchMethod: "landing domain janet.lk",
      countryCaptured: "LK", countries: ["LK"], region: null,
      landingUrl: "https://janet.lk/search?q=FACIAL+KIT", landingDomain: "janet.lk",
      postUrl: null,
      creativeCenterUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209763168272/pc/en",
      durationSeconds: 10.167, objective: "Video Views", objectives: ["Video Views", "Conversions"],
      industry: "Skincare", industryId: "14103000000", industryGroup: "Beauty & Personal Care",
      adLanguage: "si", budgetLevel: "Medium", brandName: null, music: null,
      coverUrl: "https://p16-sign.tiktokcdn.com/cover.jpg", videoUrls: [],
    },
    details: TIKTOK_DETAILS,
  },
  {
    id: "tt-minimal",
    competitor: "Spa Ceylon",
    platform: "tiktok",
    adArchiveId: "7535774556650192897",
    source: "tiktok_creative_center",
    adText: "Only likes and a cover were stored for this ad.",
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-11-05",
    endDate: null,
    daysRunning: 0,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: null,
    creativeUrls: [ASSET.image2],
    adDetailUrl: "https://ads.tiktok.com/business/creativecenter/topads/7535774556650192897/pc/en",
    capturedAt: "2026-11-05T11:01:25Z",
    lastSeenAt: "2026-11-09T10:00:00Z",
    previewCacheUrl: ASSET.image2,
    preview: { kind: "image", posterUrl: ASSET.image2, imageUrls: [ASSET.image2], videoUrls: [] },
    tiktok: {
      metrics: { likes: 42 },
      raw: { coverUrl: ASSET.image2, image_url: ASSET.image2 },
      firstSeen: "2026-11-05T11:01:25Z", lastSeen: "2026-11-09T10:00:00Z",
      source: "tiktok_creative_center", matchMethod: null, countryCaptured: null,
      countries: [], region: null, landingUrl: null, landingDomain: null, postUrl: null,
      creativeCenterUrl: "https://ads.tiktok.com/business/creativecenter/topads/7535774556650192897/pc/en",
      durationSeconds: null, objective: null, objectives: [], industry: null, industryId: null,
      industryGroup: null, adLanguage: null, budgetLevel: null, brandName: null, music: null,
      coverUrl: ASSET.image2, videoUrls: [],
    },
    details: { ...TIKTOK_DETAILS, adLibraryUrl: "https://ads.tiktok.com/business/creativecenter/topads/7535774556650192897/pc/en" },
  },
  {
    id: "tt-boosted",
    competitor: "Blushme",
    platform: "tiktok",
    adArchiveId: "7702032852698926343",
    source: "tiktok_spark",
    adText: "Blackheads, be gone! Meet your Medicube Zero Pore Blackhead Routine",
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-10-28",
    endDate: null,
    daysRunning: 0,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: null,
    creativeUrls: [],
    adDetailUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
    capturedAt: "2026-11-05T19:45:19Z",
    lastSeenAt: "2026-11-09T10:00:00Z",
    previewCacheUrl: null,
    preview: { kind: "video", posterUrl: null, imageUrls: [], videoUrls: [] },
    tiktok: {
      metrics: {
        likes: 11307, comments: 19, shares: 654, views: 733211, saves: 4095, downloads: 73,
        region: "LK", music: "original sound - blushme.lk",
        match_method: "Adyntel resolved @blushme.lk",
      },
      raw: {
        aweme_id: "7702032852698926343", is_ad: true, desc: "Blackheads, be gone!",
        posted_at: 1793173410, region: "LK",
        url: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
        stats: { play_count: 733211, digg_count: 11307, comment_count: 19, share_count: 654 },
        music: { title: "original sound - blushme.lk" },
      },
      firstSeen: "2026-11-05T19:45:19Z", lastSeen: "2026-11-09T10:00:00Z",
      source: "tiktok_spark", matchMethod: "Adyntel resolved @blushme.lk",
      countryCaptured: "LK", countries: [], region: "LK",
      landingUrl: null, landingDomain: null,
      postUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
      creativeCenterUrl: null, durationSeconds: null, objective: null, objectives: [],
      industry: null, industryId: null, industryGroup: null, adLanguage: null,
      budgetLevel: null, brandName: null, music: "original sound - blushme.lk",
      coverUrl: null, videoUrls: [],
    },
    details: { ...TIKTOK_DETAILS, adLibraryUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343" },
  },
  {
    id: "tt-expired",
    competitor: "Janet",
    platform: "tiktok",
    adArchiveId: "7599993214196383761",
    source: "tiktok_creative_center",
    adText: "This video link has expired.",
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-11-05",
    endDate: null,
    daysRunning: 0,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: "High",
    creativeUrls: [ASSET.poster, "https://video.example.invalid/expired.mp4"],
    adDetailUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993214196383761/pc/en",
    capturedAt: "2026-11-05T19:45:19Z",
    lastSeenAt: "2026-11-09T10:00:00Z",
    previewCacheUrl: ASSET.poster,
    preview: {
      kind: "video", posterUrl: ASSET.poster, imageUrls: [ASSET.poster],
      videoUrls: ["https://video.example.invalid/expired.mp4"],
    },
    tiktok: {
      metrics: { likes: 8393, comments: 25, shares: 43, ctr_top_percent: 42, ctr_rank: 6 },
      raw: {
        durationSeconds: 19.968, coverUrl: ASSET.poster, image_url: ASSET.poster,
        videoUrl720p: "https://video.example.invalid/expired.mp4", countries: ["LK"],
        objective: "Conversions", industry: "Skincare", industryId: "14103000000",
      },
      firstSeen: "2026-11-05T19:45:19Z", lastSeen: "2026-11-09T10:00:00Z",
      source: "tiktok_creative_center", matchMethod: "landing domain janet.lk",
      countryCaptured: "LK", countries: ["LK"], region: null,
      landingUrl: "https://janet.lk/search?q=FACIAL+KIT", landingDomain: "janet.lk",
      postUrl: null,
      creativeCenterUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993214196383761/pc/en",
      durationSeconds: 19.968, objective: "Conversions", objectives: ["Conversions"],
      industry: "Skincare", industryId: "14103000000", industryGroup: "Beauty & Personal Care",
      adLanguage: null, budgetLevel: "High", brandName: null, music: null,
      coverUrl: ASSET.poster, videoUrls: ["https://video.example.invalid/expired.mp4"],
    },
    details: { ...TIKTOK_DETAILS, adLibraryUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993214196383761/pc/en" },
  },
  {
    id: "tt-sinhala",
    competitor: "Janet",
    platform: "tiktok",
    adArchiveId: "7599993209762955280",
    source: "tiktok_creative_center",
    adText: LONG_SINHALA,
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-11-05",
    endDate: null,
    daysRunning: 0,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: "Low",
    creativeUrls: [ASSET.image1],
    adDetailUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209762955280/pc/en",
    capturedAt: "2026-11-05T19:45:19Z",
    lastSeenAt: "2026-11-09T10:00:00Z",
    previewCacheUrl: ASSET.image1,
    preview: { kind: "image", posterUrl: ASSET.image1, imageUrls: [ASSET.image1], videoUrls: [] },
    tiktok: {
      metrics: { likes: 1255, comments: 4, shares: 0, ctr_top_percent: 76, ctr_rank: 8, retention_2s: 0.1117, retention_6s: 0.0397, retention_end: 0.0122 },
      raw: {
        durationSeconds: 13.374, coverUrl: ASSET.image1, image_url: ASSET.image1,
        countries: ["LK"], objective: "Conversions", industry: "Skincare",
        industryId: "14103000000", adLanguage: "si",
      },
      firstSeen: "2026-11-05T19:45:19Z", lastSeen: "2026-11-09T10:00:00Z",
      source: "tiktok_creative_center", matchMethod: "landing domain janet.lk",
      countryCaptured: "LK", countries: ["LK"], region: null,
      landingUrl: "https://janet.lk/search?q=FACIAL+KIT", landingDomain: "janet.lk",
      postUrl: null,
      creativeCenterUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209762955280/pc/en",
      durationSeconds: 13.374, objective: "Conversions", objectives: ["Conversions"],
      industry: "Skincare", industryId: "14103000000", industryGroup: "Beauty & Personal Care",
      adLanguage: "si", budgetLevel: "Low", brandName: null, music: null,
      coverUrl: ASSET.image1, videoUrls: [],
    },
    details: { ...TIKTOK_DETAILS, adLibraryUrl: "https://ads.tiktok.com/business/creativecenter/topads/7599993209762955280/pc/en" },
  },
];

export const P51_TIKTOK_ADS_RESPONSE = {
  totalAds: P51_TIKTOK_ADS.length,
  totalStored: P51_TIKTOK_ADS.length,
  platforms: ["tiktok"],
  ads: P51_TIKTOK_ADS,
};

export const P7_TIKTOK_BROKEN_RESPONSE = {
  ...P51_TIKTOK_ADS_RESPONSE,
  ads: P51_TIKTOK_ADS.map((ad) => (ad.id === "tt-full" ? {
    ...ad,
    previewCacheUrl: "https://example.invalid/broken.jpg",
    preview: {
      kind: "video",
      posterUrl: "https://example.invalid/broken.jpg",
      imageUrls: ["https://example.invalid/broken.jpg"],
      videoUrls: [],
    },
    tiktok: { ...ad.tiktok, coverUrl: "https://example.invalid/broken.jpg" },
  } : ad)),
};

// ---------------------------------------------------------------- P7 organic media ---

export const MANY_ADS_RESPONSE = {
  ...ADS_RESPONSE,
  totalAds: 25,
  totalStored: 25,
  ads: Array.from({ length: 25 }, (_, index) => ({
    ...ADS[0],
    id: `ad-many-${index + 1}`,
    adArchiveId: `many-${index + 1}`,
    adText: `Ad ${index + 1}: ${ADS[0].adText}`,
  })),
};

export const ONE_AD_RESPONSE = {
  ...ADS_RESPONSE,
  totalAds: 1,
  totalStored: 1,
  ads: [ADS[0]],
};

/**
 * 16 rows for the check picker: 10 brands that have ads, two deliberate DUPLICATES by
 * name (different ids — the shape /api/competitors/check returns for one brand with
 * several platform rows) and brands with no ads at all.
 */
export const CHECK_COMPETITORS = [
  { id: "c-spa-fb", name: "Spa Ceylon" },
  { id: "c-spa-ig", name: "Spa Ceylon" },
  { id: "c-janet-fb", name: "Janet" },
  { id: "c-janet-tt", name: "Janet" },
  { id: "c-orion-fb", name: "orion xo" },
  { id: "c-essential-fb", name: "essential.lk" },
  { id: "c-hibeauty-fb", name: "hibeauty.lk" },
  { id: "c-runrabbit-fb", name: "runrabbit" },
  { id: "c-real-fb", name: "Real Cosmetics" },
  { id: "c-angel-fb", name: "angel beauty" },
  { id: "c-liberty-fb", name: "libertystore.lk" },
  { id: "c-blushme-fb", name: "Blushme" },
  { id: "c-glow-fb", name: "Glow Skin" },
  { id: "c-kiki-fb", name: "Kiki beauty" },
  { id: "c-nautral-fb", name: "Nautral Cosmeitcs" },
  { id: "c-beautyharbour-fb", name: "beautyharbour.lk" },
];

export const CHECK_RESPONSE = {
  runs: [],
  competitors: CHECK_COMPETITORS,
  cooldownMinutes: 60,
  defaultAdsPerCompetitor: 2,
  maxAdsPerCompetitor: 10,
};

export const POSTS_RESPONSE = {
  status: "STANDBY",
  lastRun: "2026-11-05T14:19:12Z",
  lastSync: "2026-11-05T14:19:12Z",
  postsIngested: 5,
  platformCounts: { instagram: 2, tiktok: 1, youtube: 1, facebook: 1 },
  platformRows: { instagram: 16, tiktok: 16, youtube: 1, facebook: 15 },
  schedule: { weekday: "sunday", hour: 3, text: "Scheduled weekly: Sundays 03:00" },
  scan: {
    runId: "scan-1",
    status: "completed",
    startedAt: "2026-11-05T14:15:00Z",
    finishedAt: "2026-11-05T14:19:12Z",
    error: null,
    results: [
      { competitor: "Spa Ceylon", platform: "instagram", account: "spacelyon", posts_added: 1, posts_skipped: 0, error: null },
      { competitor: "Janet", platform: "facebook", account: "janet", posts_added: 0, posts_skipped: 0, error: "provider timeout" },
    ],
  },
  posts: [
    {
      id: "post-1",
      platform: "instagram",
      competitor: "Spa Ceylon",
      mediaType: "reel",
      thumbnailUrl: ASSET.poster,
      mediaUrls: [],
      caption: "New turmeric glow serum for the festive season",
      hashtags: "#spiceceylon #glow",
      date: "2026-11-04",
      views: 12000,
      likes: 940,
      comments: 41,
      url: "https://www.instagram.com/p/abc123/",
      isShort: true,
      durationSeconds: 21,
      contentType: "reel",
    },
    {
      id: "post-2",
      platform: "tiktok",
      competitor: "Janet",
      mediaType: "reel",
      thumbnailUrl: ASSET.image1,
      mediaUrls: [],
      caption: "Three-step night routine",
      hashtags: "#janet",
      date: "2026-11-03",
      views: 48000,
      likes: 3100,
      comments: 120,
      url: "https://www.tiktok.com/@janet/video/2",
      isShort: true,
      durationSeconds: 34,
      contentType: "short",
    },
    {
      id: "post-hidden",
      platform: "instagram",
      competitor: "Hi Beauty",
      mediaType: "carousel",
      thumbnailUrl: ASSET.image2,
      mediaUrls: [ASSET.image2, ASSET.poster],
      caption: LONG_SINHALA,
      hashtags: ["skincare", "microneedling", "prp"],
      date: "2026-10-04T18:29:32+00:00",
      views: -1,
      likes: -1,
      comments: -1,
      url: "https://www.instagram.com/p/hidden/",
      isShort: true,
      durationSeconds: 18,
      contentType: "reel",
    },
    {
      id: "post-zero",
      platform: "facebook",
      competitor: "Janet",
      mediaType: "photo",
      thumbnailUrl: ASSET.image1,
      mediaUrls: [ASSET.image1],
      caption: "A real zero stays zero",
      hashtags: "[]",
      date: "2026-10-28",
      views: null,
      likes: 0,
      comments: 0,
      url: "https://www.facebook.com/janet/posts/1",
      isShort: false,
      durationSeconds: null,
      contentType: "post",
    },
    {
      id: "post-youtube",
      platform: "youtube",
      competitor: "Spa Ceylon",
      mediaType: "short",
      thumbnailUrl: ASSET.poster,
      mediaUrls: [],
      caption: "YouTube short",
      hashtags: ["shorts"],
      date: "2026-10-20",
      views: 1000,
      likes: null,
      comments: null,
      url: "https://www.youtube.com/watch?v=abc",
      isShort: true,
      durationSeconds: 40,
      contentType: null,
    },
  ],
};

export const HEALTH_RESPONSE = { status: "ok", checks: { supabase: "ok", backend: "ok" } };

/** A stored report as `/api/competitors/reports/[reportId]` returns it (P4.2 STEP 5). */
export const REPORT_RESPONSE = {
  id: "720171ee-0000-4000-8000-000000000000",
  createdAt: "2026-11-05T04:10:00.000Z",
  status: "ready",
  model: "nvidia/nemotron-3.5-lightning:free",
  factsHash: "abc123",
  checkRunId: "3415efc7-0000-4000-8000-000000000000",
  hasPdf: false,
  facts: {
    history_state: "comparison",
    capture_count: 2,
    first_captured_at: "2026-11-01T03:00:00+00:00",
    latest_captured_at: "2026-11-05T03:00:00+00:00",
    ranking: {
      rows: [
        { rank: 1, name: "Spa Ceylon", values: { followers_growth_pct: 2.4, active_ads: 2, new_ads: 1, avg_days_running_active: 12 } },
        { rank: 2, name: "Janet", values: { followers_growth_pct: null, active_ads: 2, new_ads: 0, avg_days_running_active: 8 } },
      ],
    },
    competitors: [
      {
        competitor_id: "c-spa-fb",
        name: "Spa Ceylon",
        capture_count: 2,
        history_state: "comparison",
        followers: {
          instagram: {
            latest: 41200,
            previous: 40234,
            change_previous: { absolute: 966, percent: 2.4 },
            likes_total: null,
            history: [{ followers: 40000 }, { followers: 40234 }, { followers: 41200 }],
          },
        },
        ads: {
          active: 2, kept: 2, new: ["ad-1"], rotated_out: [], stopped: [],
          avg_days_running_active: 12,
          longest_running: { ad_id: "ad-1", days_running: 16 },
          platforms: ["facebook"], variants: 1,
          detail: [{
            ad_id: "ad-1", start_date: "2026-09-08", days_running: 58, is_active: true,
            platforms: ["facebook"], text_excerpt: "Turmeric glow serum — festive launch.",
          }],
        },
      },
      {
        competitor_id: "c-janet-fb",
        name: "Janet",
        capture_count: 2,
        history_state: "comparison",
        followers: {},
        ads: {
          active: 2, kept: 2, new: [], rotated_out: ["ad-9"], stopped: [],
          avg_days_running_active: 8, longest_running: { ad_id: "ad-2", days_running: 8 },
          platforms: ["facebook"], variants: null, detail: [],
        },
      },
    ],
    data_limits: {
      meta_ads_metrics: "Meta returns no likes, comments, shares, spend, reach or impressions for Sri Lanka",
      tiktok_ads: "The TikTok ad library has no data for Sri Lanka",
    },
  },
  verdict: {
    overall_summary: "Spa Ceylon grew its Instagram audience and kept 2 active ads; Janet has no follower data.",
    per_competitor: [
      { competitor_id: "c-spa-fb", verdict: "Spa Ceylon holds 2 active ads.", strengths: ["966 more Instagram followers"], risks: ["no spend or reach data"] },
      { competitor_id: "c-janet-fb", verdict: "Janet keeps 2 active ads with no follower history.", strengths: [], risks: ["no follower data"] },
    ],
    recommended_actions: ["Compare the next capture", "Watch the 16-day ad"],
  },
};

export const REPORTS_LIST_RESPONSE = {
  reports: [
    { id: "720171ee-0000-4000-8000-000000000000", createdAt: "2026-11-05T04:10:00.000Z", status: "ready", model: "nvidia/nemotron-3.5-lightning:free" },
    { id: "11111111-0000-4000-8000-000000000000", createdAt: "2026-11-01T03:20:00.000Z", status: "ai_unavailable", model: null },
  ],
};

export const P7_POSTS_RESPONSE = {
  ...POSTS_RESPONSE,
  postsIngested: 7,
  platformCounts: { instagram: 2, tiktok: 2, youtube: 2, facebook: 1 },
  platformRows: { instagram: 16, tiktok: 16, youtube: 1, facebook: 15 },
  youtube: { rows: 1, token: false, dataApiKey: false },
  posts: [
    {
      id: "tt-carousel",
      platform: "tiktok",
      competitor: "Real Cosmetics",
      mediaType: "carousel",
      thumbnailUrl: ASSET.image1,
      mediaUrls: [ASSET.image1, ASSET.image2],
      caption: "CeraVe Acne Control Cleanser #cerave #pimple",
      hashtags: ["cerave", "pimple"],
      date: "2023-10-22T09:19:46+00:00",
      views: 3500000,
      likes: 89200,
      comments: 303,
      shares: 1401,
      saves: 30113,
      durationSeconds: null,
      url: "https://www.tiktok.com/@realcosmeticsofficialsl/video/7292710082096221458",
    },
    {
      id: "ig-carousel",
      platform: "instagram",
      competitor: "Spa Ceylon",
      mediaType: "carousel",
      thumbnailUrl: ASSET.image2,
      mediaUrls: [ASSET.image2, ASSET.poster],
      caption: "Donate now at raise.spaceylon.com #MakeTheirJourneyLighter #SpaCeylon",
      hashtags: ["MakeTheirJourneyLighter", "SpaCeylon"],
      date: "2026-11-08T11:00:02+00:00",
      views: null,
      likes: 1082,
      comments: 1,
      shares: null,
      saves: null,
      durationSeconds: null,
      url: "https://www.instagram.com/p/DfemXSVFCy8/",
    },
    {
      id: "ig-reel",
      platform: "instagram",
      competitor: "hibeauty.lk",
      mediaType: "reel",
      thumbnailUrl: ASSET.poster,
      mediaUrls: [],
      caption: "Kojic Acid + Turmeric skincare routine",
      hashtags: ["skincare"],
      date: "2026-10-03T04:15:06+00:00",
      views: null,
      likes: null,
      comments: 0,
      shares: null,
      saves: null,
      durationSeconds: 110,
      url: "https://www.instagram.com/p/DeBLY_IO1JV/",
    },
    {
      id: "fb-reel",
      platform: "facebook",
      competitor: "Janet",
      mediaType: "reel",
      thumbnailUrl: ASSET.image1,
      mediaUrls: [],
      caption: "Happy Deepavali!!!\nදීපවාලි වලට මම ready වුනේ මේ විදිහට",
      hashtags: ["Deepavali"],
      date: "2026-11-08T05:00:23+00:00",
      views: 4098,
      likes: 48,
      comments: 0,
      shares: 0,
      saves: null,
      durationSeconds: 8,
      url: "https://www.facebook.com/reel/2304733813716711/",
    },
    {
      id: "yt-video",
      platform: "youtube",
      competitor: "Spa Ceylon",
      mediaType: "video",
      thumbnailUrl: ASSET.poster,
      mediaUrls: [],
      caption: "YouTube video title",
      hashtags: ["beauty"],
      date: "2026-10-01T00:00:00+00:00",
      views: 12000,
      likes: 940,
      comments: 41,
      shares: null,
      saves: null,
      durationSeconds: 615,
      url: "https://www.youtube.com/watch?v=abc",
    },
    {
      id: "yt-short",
      platform: "youtube",
      competitor: "Spa Ceylon",
      mediaType: "short",
      thumbnailUrl: ASSET.image2,
      mediaUrls: [],
      caption: "YouTube Short title",
      hashtags: ["shorts"],
      date: "2026-10-02T00:00:00+00:00",
      views: 5000,
      likes: 120,
      comments: 5,
      shares: null,
      saves: null,
      durationSeconds: 45,
      url: "https://www.youtube.com/shorts/xyz",
    },
    {
      id: "tt-photo-no-media",
      platform: "tiktok",
      competitor: "Janet",
      mediaType: "photo",
      thumbnailUrl: null,
      mediaUrls: [],
      caption: "No media captured for this photo post",
      hashtags: [],
      date: "2026-10-20T00:00:00+00:00",
      views: null,
      likes: 42,
      comments: null,
      shares: null,
      saves: null,
      durationSeconds: null,
      url: "https://www.tiktok.com/@janetsrilanka/photo/1",
    },
  ],
};

export const P7_FAILED_POSTS_RESPONSE = {
  ...P7_POSTS_RESPONSE,
  postsIngested: 8,
  platformCounts: { ...P7_POSTS_RESPONSE.platformCounts, instagram: 3 },
  posts: [
    ...P7_POSTS_RESPONSE.posts,
    {
      id: "ig-failed",
      platform: "instagram",
      competitor: "Hi Beauty",
      mediaType: "photo",
      thumbnailUrl: "https://example.invalid/missing.jpg",
      mediaUrls: ["https://example.invalid/missing.jpg"],
      caption: "A failed thumbnail must show a designed placeholder",
      hashtags: [],
      date: "2026-10-21T00:00:00+00:00",
      views: null,
      likes: 10,
      comments: null,
      shares: null,
      saves: null,
      durationSeconds: null,
      url: "https://www.instagram.com/p/failed/",
    },
  ],
};

