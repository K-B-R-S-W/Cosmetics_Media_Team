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