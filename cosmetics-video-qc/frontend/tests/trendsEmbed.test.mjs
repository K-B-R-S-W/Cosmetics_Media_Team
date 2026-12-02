/**
 * The clipped TikTok embed: the DOM/CSS contract that always runs.
 *
 * The real white bands cannot be reproduced offline (they are painted by TikTok's
 * own document), so this test pins the contract instead:
 *
 *   - the measurement and the derived crop numbers are internally consistent;
 *   - the crop scales the iframe so the measured CONTENT box fills the stage;
 *   - the stage clips, is the measured aspect ratio, and is dark underneath, so a
 *     future TikTok layout change can only ever show a dark frame — never white;
 *   - the dialog shrinks to fit and keeps every existing detail.
 *
 * The pixel-level proof lives in the opt-in real-embed spec.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import {
  EMBED_ASPECT,
  EMBED_STAGE_MAX_WIDTH,
  TIKTOK_EMBED_LAYOUT,
  embedIframeStyle,
  isValidLayout,
} from "../src/app/trends/embedLayout.js";

const CSS = fs.readFileSync(
  fileURLToPath(new URL("../src/app/globals.css", import.meta.url)),
  "utf8",
);
const DIALOG = fs.readFileSync(
  fileURLToPath(new URL("../src/app/trends/TrendEmbedDialog.jsx", import.meta.url)),
  "utf8",
);
const PLAYER = fs.readFileSync(
  fileURLToPath(new URL("../src/app/trends/TrendPlayer.jsx", import.meta.url)),
  "utf8",
);

/** The rule body for one selector, with comments stripped. */
function rule(selector) {
  const start = CSS.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} rule missing`);
  const end = CSS.indexOf("}", start);
  return CSS.slice(start, end);
}

test("the measured layout is internally consistent", () => {
  assert.ok(isValidLayout(), "the measured layout must be sane");
  const l = TIKTOK_EMBED_LAYOUT;
  // The content box sits inside the iframe with the white bands the measurement found:
  // left 18, right 17, bottom 62, top 0.
  assert.equal(l.iframeWidth - (l.contentLeft + l.contentWidth), 17);
  assert.equal(l.iframeHeight - (l.contentTop + l.contentHeight), 62);
  assert.equal(l.contentLeft, 18);
  assert.equal(l.contentTop, 0);
  // A broken measurement is rejected rather than producing a silly crop.
  assert.equal(isValidLayout({ ...l, contentLeft: 400 }), false);
  assert.equal(isValidLayout({ ...l, contentWidth: 0 }), false);
  assert.equal(isValidLayout({ ...l, contentHeight: Number.NaN }), false);
});

test("the stage keeps the measured 9:16 portrait ratio", () => {
  assert.ok(Math.abs(EMBED_ASPECT - 325 / 578) < 1e-9);
  // 0.5623 — the same portrait shape the card grid uses.
  assert.ok(EMBED_ASPECT > 0.55 && EMBED_ASPECT < 0.57);
  assert.equal(EMBED_STAGE_MAX_WIDTH, 325);
  assert.match(rule(".tr-embed-stage"), /aspect-ratio:\s*325\s*\/\s*578/);
});

test("the iframe is scaled and offset so the content box fills the stage", () => {
  const style = embedIframeStyle();
  // 360 / 325 = 110.77%, 640 / 578 = 110.73%.
  assert.equal(style.width, "110.7692%");
  assert.equal(style.height, "110.7266%");
  // The measured 18px left band is 5.5385% of the 325px content box, which is the
  // axis that scales: expressing it against the iframe's 360px width would shrink the
  // shift whenever the stage narrows and reopen the band on a phone.
  assert.equal(style.left, "-5.5385%");
  // The content starts at the iframe's top edge.
  assert.equal(style.top, "0.0000%");
  // Percentages of the stage, never margins: a negative margin moved with the stage.
  assert.equal("marginLeft" in style, false);
  assert.equal("marginTop" in style, false);

  const stageWidth = TIKTOK_EMBED_LAYOUT.contentWidth;   // 325
  const stageHeight = TIKTOK_EMBED_LAYOUT.contentHeight; // 578
  const drawnWidth = (Number(style.width.replace("%", "")) / 100) * stageWidth;   // 360
  const drawnHeight = (Number(style.height.replace("%", "")) / 100) * stageHeight; // 640
  // `left` is a percentage of the containing block (the stage), like any absolute offset.
  const leftEdge = (Number(style.left.replace("%", "")) / 100) * stageWidth;

  assert.ok(Math.abs(drawnWidth - 360) < 0.01, "the iframe is drawn at its original 360px width");
  assert.ok(Math.abs(drawnHeight - 640) < 0.01, "the iframe is drawn at its original 640px height");
  // Tolerances are hundredths of a pixel: the style strings are rounded to four
  // decimals of a percent, which is invisible but not exact.
  assert.ok(Math.abs(leftEdge + TIKTOK_EMBED_LAYOUT.contentLeft) < 0.01,
    "the iframe's left edge hides exactly the measured left band");
  // Both white bands fall outside the clip.
  assert.ok(leftEdge + drawnWidth >= stageWidth, "the right band falls outside the clip");
  assert.ok(drawnHeight >= stageHeight, "the bottom strip falls outside the clip");
});

test("the stage clips, is dark underneath and cannot show white", () => {
  const stage = rule(".tr-embed-stage");
  assert.match(stage, /overflow:\s*hidden/, "the stage must clip");
  assert.match(stage, /background:\s*#000/, "the stage must be dark underneath");
  assert.match(stage, /position:\s*relative/);
  assert.match(stage, /border-radius/, "same radius as the other cards");

  const iframe = rule(".tr-embed-iframe");
  assert.match(iframe, /position:\s*absolute/);
  assert.match(iframe, /background:\s*#000/);
  // The iframe must not paint a white box of its own either.
  assert.equal(/background:\s*#fff|background:\s*white/i.test(iframe), false);
});

test("the dialog shrinks to fit: player column plus a ~380px details column", () => {
  const panel = rule(".tr-modal-panel-embed");
  // 325 stage + 18 gap + 380 details + 36 padding = 759.
  assert.match(panel, /width:\s*min\(calc\(325px \+ 18px \+ 380px \+ 36px\), 100%\)/);

  const details = rule(".tr-modal-details");
  assert.match(details, /flex:\s*0 1 380px/);
  assert.match(details, /max-width:\s*380px/);
});

test("both players use the same stage and keep Esc, close, focus and Open on TikTok", () => {
  // The embed dialog clips; the saved-copy popup uses the identical 325 x 578 box.
  assert.match(DIALOG, /tr-embed-stage/);
  assert.match(DIALOG, /embedIframeStyle\(\)/);
  assert.match(PLAYER, /tr-modal-panel-embed/);
  assert.match(rule(".tr-modal-frame-video"), /aspect-ratio:\s*325\s*\/\s*578/);

  for (const source of [DIALOG, PLAYER]) {
    assert.match(source, /useTrendsDialog\(true, onClose\)/);
    assert.match(source, /aria-label="Close"/);
  }
  // Open on TikTok is still offered by both.
  assert.match(DIALOG, /Open on TikTok/);
  assert.match(PLAYER, /Open on TikTok/);
});

test("the details are unchanged: caption, creator, chips, Open on TikTok", () => {
  for (const previous of [
    // A3: the caption/creator are DEDECODED before they are painted, so the literal
    // expression changed from `item.caption` to the decoded `caption`. The guarantee
    // is the same: the dialog still shows a caption, a creator, the chips and a link.
    "caption || \"No caption\"",
    "initialsFor(creator)",
    "<ReachChip value={item.outlier} />",
    "views</span>",
    "likes</span>",
    "Open on TikTok",
  ]) {
    assert.ok(DIALOG.includes(previous), `the embed dialog must keep ${previous}`);
  }
  // The interactive set, complete: close, Shortlist, Not relevant, and the Retry that
  // only appears with an error. Nothing else was added.
  const buttons = DIALOG.match(/<button/g) || [];
  assert.equal(buttons.length, 4, "close + Shortlist + Not relevant + Retry");
  const testIds = [...DIALOG.matchAll(/data-testid="(trends-[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    testIds.filter((id) => id.startsWith("trends-popup-")).sort(),
    [
      "trends-popup-error",
      "trends-popup-hide",
      "trends-popup-open-tiktok",
      "trends-popup-retry",
      "trends-popup-saving",
      "trends-popup-shortlist",
    ],
  );
});
