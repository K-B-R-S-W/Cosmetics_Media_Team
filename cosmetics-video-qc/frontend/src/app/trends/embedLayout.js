/**
 * TikTok embed layout, re-measure if it changes.
 *
 * The embed at https://www.tiktok.com/embed/v2/<id> paints a white page around its
 * player, and that page is inside a cross-origin iframe, so no CSS of ours can
 * reach it. `color-scheme: dark` and `prefers-color-scheme: dark` were both
 * measured against the real embed and changed NOTHING (identical 26.1% white at
 * every width), which proves the white is painted by TikTok's document rather
 * than by the iframe's backdrop. The only fix that works is to clip: show the
 * container at the video's rectangle and push the white outside the clip.
 *
 * MEASURED 2026-11-30 with e2e/trends-embed-measure.spec.mjs against
 * video 7710269667759181070 at a 360 x 640 iframe:
 *
 *   whole iframe          360 x 640
 *   video + controls      325 x 578   at x=18, y=0
 *   white                 left 18, right 17, top 0, bottom 62
 *
 * The content is 325/578 = 0.5623, i.e. the 9:16 portrait ratio the card grid
 * already uses, which is why the clip container can keep that aspect ratio.
 *
 * Re-measure with:
 *   $env:TRENDS_EMBED_REAL="1"; npx playwright test e2e/trends-embed-measure.spec.mjs --config playwright.real.config.mjs
 * and update the numbers below. If TikTok's layout changes and the clip is wrong,
 * the user sees the dark frame, never a white block.
 */

/** Pixel measurements at the iframe's natural size. */
export const TIKTOK_EMBED_LAYOUT = Object.freeze({
  iframeWidth: 360,
  iframeHeight: 640,
  contentLeft: 18,
  contentTop: 0,
  contentWidth: 325,
  contentHeight: 578,
});

/** The stage's aspect ratio: the measured content box, 325 x 578. */
export const EMBED_ASPECT = TIKTOK_EMBED_LAYOUT.contentWidth / TIKTOK_EMBED_LAYOUT.contentHeight;

/**
 * The stage's largest width in CSS pixels.
 *
 * 325 is the measured content width, so the iframe stays at exactly the 360 px
 * layout that was measured. Making the stage wider would scale the iframe past what
 * we verified, and TikTok's embed is responsive — its padding could differ there.
 */
export const EMBED_STAGE_MAX_WIDTH = TIKTOK_EMBED_LAYOUT.contentWidth;

/**
 * The iframe style that makes the measured content box fill the stage.
 *
 * The iframe is absolutely positioned and shifted LEFT so the measured left band falls
 * outside the clip. The shift is a percentage of the STAGE, not of the iframe, because
 * that is the axis the band occupies: `18px out of the 325px content box` scales with
 * the stage. Expressing it against the iframe's own width shrinks the shift whenever
 * the stage narrows, which reopened the left band on a phone.
 *
 * Scale the iframe so its measured content box exactly covers the stage; both white
 * bands then fall outside the clip.
 */
export function embedIframeStyle(layout = TIKTOK_EMBED_LAYOUT) {
  const widthScale = layout.iframeWidth / layout.contentWidth;
  const heightScale = layout.iframeHeight / layout.contentHeight;
  return {
    // 360/325 = 110.7692% of the stage width, 640/578 = 110.7266% of its height.
    width: `${(widthScale * 100).toFixed(4)}%`,
    height: `${(heightScale * 100).toFixed(4)}%`,
    // The band is 18 of the 325 content px, i.e. 5.5385% of the stage — applied as a
    // negative `left` so the content box lands exactly on the stage's origin.
    left: `${((layout.contentLeft / layout.contentWidth) * -100).toFixed(4)}%`,
    // The content starts at the iframe's top edge.
    top: `${((layout.contentTop / layout.contentHeight) * -100).toFixed(4)}%`,
  };
}

/** True when the crop can be trusted: positive sizes and a content box inside the iframe. */
export function isValidLayout(layout = TIKTOK_EMBED_LAYOUT) {
  const numbers = Object.values(layout);
  if (!numbers.every((value) => Number.isFinite(value) && value >= 0)) return false;
  return (
    layout.contentWidth > 0
    && layout.contentHeight > 0
    && layout.iframeWidth > layout.contentLeft
    && layout.iframeHeight > layout.contentTop
    && layout.contentLeft + layout.contentWidth <= layout.iframeWidth
    && layout.contentTop + layout.contentHeight <= layout.iframeHeight
  );
}
