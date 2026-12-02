import test from "node:test";
import assert from "node:assert/strict";
import { extractDirtyKeyUpdates, isAllowedKeyName, maskConfiguredKeys, maskSavedKeyUpdates, MASKED_SECRET } from "../src/lib/settingsKeyPolicy.js";

test("key responses mask secrets and updates ignore unchanged masks", () => {
  const masked = maskConfiguredKeys({ GEMINI_API_KEY_VIDEO: "secret", SUPABASE_URL: "https://db.test" });
  assert.equal(masked.gemini.GEMINI_API_KEY_VIDEO, MASKED_SECRET);
  assert.equal(masked.supabase, undefined);
  assert.deepEqual(
    extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: MASKED_SECRET }, youtube: { YOUTUBE_API_KEY: "new" } }),
    { YOUTUBE_API_KEY: "new" }
  );
});

test("the gemini group is ONE video key and there is no openrouter group", () => {
  const masked = maskConfiguredKeys({ YOUTUBE_API_KEY: "secret" });
  assert.deepEqual(Object.keys(masked.gemini), ["GEMINI_API_KEY_VIDEO"]);
  assert.equal(masked.openrouter, undefined);
  assert.deepEqual(Object.keys(masked.youtube), ["YOUTUBE_API_KEY"]);
  assert.equal(masked.youtube.YOUTUBE_API_KEY, MASKED_SECRET);
  // the old pool slots are not accepted any more
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: "legacy" } }), {});
});

test("key updates ignore blanks and all-mask placeholders", () => {
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: "   " } }), {});
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: "********" } }), {});
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: "\u2022\u2022\u2022" } }), {});
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: " *real* " } }), { GEMINI_API_KEY_VIDEO: "*real*" });
  assert.throws(() => extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: "bad\nvalue" } }));
});

test("saved secret values are replaced in client state while public endpoints remain visible", () => {
  const current = {
    acrcloud: { ACRCLOUD_ACCESS_KEY: "secret-value", ACRCLOUD_HOST: "https://api.example" },
  };
  assert.deepEqual(
    maskSavedKeyUpdates(current, new Set(["acrcloud.ACRCLOUD_ACCESS_KEY", "acrcloud.ACRCLOUD_HOST"])),
    { acrcloud: { ACRCLOUD_ACCESS_KEY: MASKED_SECRET, ACRCLOUD_HOST: "https://api.example" } }
  );
  assert.equal(current.acrcloud.ACRCLOUD_ACCESS_KEY, "secret-value");
});

test("the Face++ group is gone: it is not a key group and its names are rejected", () => {
  // C: Face++ was removed completely. A stale Settings form must not be able to
  // save FACEPP_* keys any more, and the masked response must not offer the group.
  const masked = maskConfiguredKeys({ FACEPP_API_KEY: "leftover" });
  assert.equal(masked.facepp, undefined);
  assert.deepEqual(
    extractDirtyKeyUpdates({ facepp: { FACEPP_API_KEY: "new", FACEPP_API_URL: "https://x" } }),
    {},
  );
  assert.equal(isAllowedKeyName("FACEPP_API_KEY"), false);
  assert.equal(isAllowedKeyName("FACEPP_API_SECRET"), false);
  assert.equal(isAllowedKeyName("FACEPP_API_URL"), false);
});
