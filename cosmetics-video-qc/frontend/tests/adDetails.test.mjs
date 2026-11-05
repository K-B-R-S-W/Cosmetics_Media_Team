import test from "node:test";
import assert from "node:assert/strict";

import {
  NOT_PROVIDED_FOR_LK,
  adImages,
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

test("an empty payload still returns a usable shape", () => {
  const details = buildAdDetails({}, { adArchiveId: "1" });
  // Only the derived status and the ad id survive; no payload field is invented.
  assert.deepEqual(details.groups.map((group) => group.title), ["When", "Meta labels"]);
  const labels = details.groups.flatMap((group) => group.fields.map((field) => field.label));
  assert.deepEqual(labels, ["Status", "Ad archive id"]);
  assert.equal(details.adLibraryUrl, "https://www.facebook.com/ads/library/?id=1");
});
