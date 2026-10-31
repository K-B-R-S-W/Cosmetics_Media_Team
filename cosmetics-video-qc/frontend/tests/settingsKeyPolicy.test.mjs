import test from "node:test";
import assert from "node:assert/strict";
import { extractDirtyKeyUpdates, maskConfiguredKeys, maskSavedKeyUpdates, MASKED_SECRET } from "../src/lib/settingsKeyPolicy.js";

test("key responses mask secrets and updates ignore unchanged masks", () => {
  const masked = maskConfiguredKeys({ GEMINI_API_KEY_1: "secret", SUPABASE_URL: "https://db.test" });
  assert.equal(masked.gemini.GEMINI_API_KEY_1, MASKED_SECRET);
  assert.equal(masked.supabase, undefined);
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: MASKED_SECRET, GEMINI_API_KEY_2: "new" } }), { GEMINI_API_KEY_2: "new" });
});

test("key updates ignore blanks and all-mask placeholders", () => {
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: "   " } }), {});
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: "********" } }), {});
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: "\u2022\u2022\u2022" } }), {});
  assert.deepEqual(extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: " *real* " } }), { GEMINI_API_KEY_1: "*real*" });
  assert.throws(() => extractDirtyKeyUpdates({ gemini: { GEMINI_API_KEY_1: "bad\nvalue" } }));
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
