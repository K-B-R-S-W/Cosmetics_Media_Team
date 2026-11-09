import test from "node:test";
import assert from "node:assert/strict";

import {
  categoryLabel,
  isVideoMedia,
  mediaTypeLabel,
  photoCountLabel,
  platformLabel,
  postCategory,
  postDurationLabel,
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
