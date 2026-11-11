import test from "node:test";
import assert from "node:assert/strict";

import {
  UNCLASSIFIED_LABEL,
  contentTypeLabel,
  isUnclassified,
  postCategory,
} from "../src/lib/postMedia.js";
import { formatPostDate } from "../src/lib/competitorPosts.js";

test("P21 a NULL content_type is labelled Unclassified", () => {
  assert.equal(UNCLASSIFIED_LABEL, "Unclassified");
  assert.equal(contentTypeLabel({ contentType: null }), "Unclassified");
  assert.equal(contentTypeLabel({}), "Unclassified");
  assert.equal(contentTypeLabel({ contentType: "" }), "Unclassified");
  assert.equal(isUnclassified({ contentType: null }), true);
  assert.equal(isUnclassified({ contentType: "product" }), false);
});

test("P21 a real label still wins and 'other' stays hidden", () => {
  assert.equal(contentTypeLabel({ contentType: "product" }), "Product");
  assert.equal(contentTypeLabel({ contentType: "educational" }), "Educational");
  assert.equal(contentTypeLabel({ contentType: "other" }), null);
  assert.equal(contentTypeLabel({ contentType: "other", productCategory: "skincare" }), "Skincare");
  assert.equal(postCategory({ contentType: null }), null);
});

test("P19 a post with no usable date says Date unknown, never Recent", () => {
  assert.equal(formatPostDate(null), "Date unknown");
  assert.equal(formatPostDate("not-a-date"), "Date unknown");
  assert.equal(formatPostDate("2026-10-04"), "4 Oct 2026");
});
