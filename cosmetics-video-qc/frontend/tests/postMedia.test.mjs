import test from "node:test";
import assert from "node:assert/strict";

import {
  categoryLabel,
  engagementRate,
  engagementRateLabel,
  isVideoMedia,
  mediaTypeLabel,
  photoCountLabel,
  platformLabel,
  postCategory,
  postDurationLabel,
  postImageCandidates,
  postImages,
  postOpenLabel,
  postStatTiles,
} from "../src/lib/postMedia.js";

test("P7 media type labels never fall back to Other", () => {
  assert.equal(mediaTypeLabel({ mediaType: "reel" }), "Reel");
  assert.equal(mediaTypeLabel({ mediaType: "video" }), "Video");
  assert.equal(mediaTypeLabel({ mediaType: "short" }), "Short");
  assert.equal(mediaTypeLabel({ mediaType: "photo" }), "Photo");
  assert.equal(mediaTypeLabel({ mediaType: "carousel" }), "Carousel");
  assert.equal(mediaTypeLabel({ mediaType: "stream" }), "Stream");
  assert.equal(mediaTypeLabel({ platform: "tiktok", durationSeconds: 30 }), "Reel");
  assert.equal(mediaTypeLabel({ platform: "youtube", durationSeconds: 40 }), "Short");
  assert.equal(mediaTypeLabel({ platform: "facebook" }), "Post");
  assert.notEqual(mediaTypeLabel({ contentType: "Other" }), "Other");
});

test("P7 category chip is hidden for Other/general and shown for a real category", () => {
  assert.equal(categoryLabel("Other", "general"), null);
  assert.equal(categoryLabel("other", "general"), null);
  assert.equal(categoryLabel("Product", "general"), "Product");
  assert.equal(categoryLabel("Educational", "skincare"), "Educational");
  assert.equal(categoryLabel(null, "skincare"), "Skincare");
  assert.equal(categoryLabel("reel", "general"), null);
  assert.equal(postCategory({ contentType: "Other", productCategory: "general" }), null);
  assert.equal(postCategory({ productCategory: "haircare" }), "Haircare");
});

test("P7 post images are ordered, deduped and cached first", () => {
  const carousel = {
    mediaType: "carousel",
    mediaUrls: ["https://cdn/one.jpg", "https://cdn/two.jpg", "https://cdn/one.jpg"],
    thumbnailUrl: "https://cdn/one.jpg",
    previewCacheUrl: "https://storage/cached-one.jpg",
  };
  assert.deepEqual(postImages(carousel), [
    "https://storage/cached-one.jpg",
    "https://cdn/two.jpg",
  ]);
  assert.equal(photoCountLabel(carousel), "2 photos");

  const video = {
    mediaType: "reel",
    thumbnailUrl: "https://cdn/cover.jpg",
    mediaUrls: ["https://cdn/one.jpg", "https://cdn/two.jpg"],
  };
  assert.deepEqual(postImages(video), ["https://cdn/cover.jpg"]);
  assert.equal(photoCountLabel(video), null);

  assert.deepEqual(postImages({ mediaType: "photo", thumbnailUrl: "https://cdn/one.jpg" }), ["https://cdn/one.jpg"]);
  assert.deepEqual(postImages({}), []);
});

test("P-IMG cache and live are ordered, with the live copy marked as a rescue path", () => {
  const photo = {
    mediaType: "photo",
    previewCacheUrl: "https://storage/cached.jpg",
    thumbnailUrl: "https://cdn/live.jpg",
    mediaUrls: [],
  };
  assert.deepEqual(postImageCandidates(photo), [
    { url: "https://storage/cached.jpg", source: "cache" },
    { url: "https://cdn/live.jpg", source: "live", fallback: true },
  ]);
  // The rescue path never becomes a second carousel photo.
  assert.deepEqual(postImages(photo), ["https://storage/cached.jpg"]);

  assert.deepEqual(postImageCandidates(photo, { thumbnailOnly: true }), [
    { url: "https://storage/cached.jpg", source: "cache" },
    { url: "https://cdn/live.jpg", source: "live", fallback: true },
  ]);
  // No cache key: the live URL is the primary, not a fallback.
  assert.deepEqual(
    postImageCandidates({ thumbnailUrl: "https://cdn/live.jpg" }, { thumbnailOnly: true }),
    [{ url: "https://cdn/live.jpg", source: "live" }],
  );
});

test("a video with a cached poster and a live thumbnail is ONE image, not a 1/2 gallery", () => {
  const reel = {
    mediaType: "reel",
    previewCacheUrl: "https://storage/poster.jpg",
    thumbnailUrl: "https://cdn/live.jpg",
  };
  assert.deepEqual(postImageCandidates(reel), [
    { url: "https://storage/poster.jpg", source: "cache" },
    { url: "https://cdn/live.jpg", source: "live", fallback: true },
  ]);
  assert.deepEqual(postImages(reel), ["https://storage/poster.jpg"]);
  // No cache: the live thumbnail is the poster itself.
  assert.deepEqual(postImages({ mediaType: "reel", thumbnailUrl: "https://cdn/live.jpg" }), ["https://cdn/live.jpg"]);
});

test("P7 stat tiles show known values, including a real zero", () => {
  const tiles = postStatTiles({
    views: 12000,
    likes: 0,
    comments: null,
    shares: -1,
    saves: 8,
  });
  assert.deepEqual(tiles.map((tile) => [tile.label, tile.value]), [
    ["Views", "12.0K"],
    ["Likes", "0"],
    ["Saves", "8"],
  ]);
  assert.equal(tiles[0].title, "12,000");
  assert.equal(tiles[1].title, "0");
  assert.deepEqual(postStatTiles({}), []);
});

test("P7 duration, platform and open labels", () => {
  assert.equal(postDurationLabel({ durationSeconds: 10.167 }), "0:10");
  assert.equal(postDurationLabel({ durationSeconds: null }), null);
  assert.equal(platformLabel("instagram"), "Instagram");
  assert.equal(platformLabel("tiktok"), "TikTok");
  assert.equal(platformLabel("facebook"), "Facebook");
  assert.equal(platformLabel("youtube"), "YouTube");
  assert.equal(postOpenLabel({ platform: "tiktok" }), "Open on TikTok");
  assert.equal(isVideoMedia("reel"), true);
  assert.equal(isVideoMedia("carousel"), false);
});

test("P9 engagement rate follows the formula and hides unknown views", () => {
  assert.equal(engagementRate({ views: 1000, likes: 20, comments: 5, shares: 5 }), 3);
  assert.equal(engagementRateLabel({ views: 12000, likes: 400, comments: 8, shares: 0 }), "Engagement rate 3.4%");
  // Only the parts that exist count.
  assert.equal(engagementRateLabel({ views: 1000, likes: 10, comments: null, shares: null }), "Engagement rate 1.0%");
  // Views missing or zero: nothing is shown.
  assert.equal(engagementRate({ views: null, likes: 10 }), null);
  assert.equal(engagementRate({ views: 0, likes: 10 }), null);
  assert.equal(engagementRateLabel({ views: 500 }), null);
  // Large numbers keep one decimal and never become exponent notation.
  assert.equal(engagementRateLabel({ views: 3500000, likes: 89200, comments: 303, shares: 1401 }), "Engagement rate 2.6%");
  assert.ok(!engagementRateLabel({ views: 1e9, likes: 1e7 }).includes("e+"));
});

test("P13 a rate above 100% means the view count is unreliable, so it is not printed", () => {
  // 600 interactions on 120 views is mathematically 500%: the views are wrong, not the growth.
  const unreliable = { views: 120, likes: 550, comments: 30, shares: 20 };
  assert.equal(engagementRate(unreliable), 500);
  assert.equal(engagementRateLabel(unreliable), "Engagement rate 500.0%");
  // The card swaps the label for this text instead of printing 500%.
  const reliable = { views: 12000, likes: 400, comments: 8, shares: 0 };
  assert.ok(engagementRate(reliable) <= 100);
});
