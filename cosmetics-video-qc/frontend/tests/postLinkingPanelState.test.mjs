import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const analyzerSrc = fs.readFileSync(path.join(ROOT, "src/app/analyzer/page.jsx"), "utf8");
const panelSrc = fs.readFileSync(path.join(ROOT, "src/app/components/PostLinkingPanel.jsx"), "utf8");

test("analyzer/page.jsx renders PostLinkingPanel with a report-scoped key and platform prop", () => {
  const match = analyzerSrc.match(/<PostLinkingPanel[\s\S]*?\/>/);
  assert.ok(match, "Expected <PostLinkingPanel ... /> in analyzer/page.jsx");
  const jsx = match[0];
  assert.match(jsx, /\bkey=\{/, "PostLinkingPanel must have a key prop so state never carries over between saved reports");
  assert.match(jsx, /\bplatform=\{/, "PostLinkingPanel must receive the prediction platform prop");
});

test("PostLinkingPanel resets state on report switch and requires an explicit publish date", () => {
  assert.match(panelSrc, /useState\(""\)/, "publishedAt should default to empty string");
  assert.doesNotMatch(panelSrc, /getDefaultPublishDateTime/, "Publish date must not default to now");
  assert.match(panelSrc, /type="datetime-local"[\s\S]*?required/, "Publish date input must be required");
  assert.match(panelSrc, /setLinkedUrl\(initialUrl \|\| null\)/, "linkedUrl must reset to null when switching to an unlinked report");
  assert.match(panelSrc, /setCheckpoints\(\[\]\)/, "checkpoints grid must reset when switching reports");
});
