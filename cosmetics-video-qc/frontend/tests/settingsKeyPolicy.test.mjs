import test from "node:test";
import assert from "node:assert/strict";
import { extractDirtyKeyUpdates, maskConfiguredKeys, maskSavedKeyUpdates, MASKED_SECRET } from "../src/lib/settingsKeyPolicy.js";

test("key responses mask secrets and updates ignore unchanged masks", () => {
  const masked = maskConfiguredKeys({ GEMINI_API_KEY_VIDEO: "secret", SUPABASE_URL: "https://db.test" });
  assert.equal(masked.gemini.GEMINI_API_KEY_VIDEO, MASKED_SECRET);
  assert.equal(masked.supabase, undefined);
  assert.deepEqual(
    extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_VIDEO: MASKED_SECRET }, openrouter: { OPENROUTER_API_KEY: "new" } }),
    { OPENROUTER_API_KEY: "new" }
  );
});

test("the gemini group is ONE video key and openrouter is its own group", () => {
  const masked = maskConfiguredKeys({ OPENROUTER_API_KEY: "secret" });
  assert.deepEqual(Object.keys(masked.gemini), ["GEMINI_API_KEY_VIDEO"]);
  assert.deepEqual(Object.keys(masked.openrouter), ["OPENROUTER_API_KEY"]);
  assert.equal(masked.openrouter.OPENROUTER_API_KEY, MASKED_SECRET);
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
    facepp: { FACEPP_API_KEY: "secret-value", FACEPP_API_URL: "https://api.example" },
  };
  assert.deepEqual(
    maskSavedKeyUpdates(current, new Set(["facepp.FACEPP_API_KEY", "facepp.FACEPP_API_URL"])),
    { facepp: { FACEPP_API_KEY: MASKED_SECRET, FACEPP_API_URL: "https://api.example" } }
  );
  assert.equal(current.facepp.FACEPP_API_KEY, "secret-value");
});
