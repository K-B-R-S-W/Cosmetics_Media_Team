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
  lastRun: "2026-11-05 03:00",
  postsIngested: 2,
  posts: [
    {
      id: "post-1",
      platform: "instagram",
      competitor: "Spa Ceylon",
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
  ],
};

export const HEALTH_RESPONSE = { status: "ok", checks: { supabase: "ok", backend: "ok" } };
