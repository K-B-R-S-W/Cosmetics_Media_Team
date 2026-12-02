/**
 * The Latest Trends popup's Shortlist / Not relevant pair.
 *
 * The owner's rule is that the popup reuses the card's logic rather than copying it,
 * so these tests pin the wiring: one handler each, shared by both surfaces, and no
 * request at all when the worker flag is off.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const PAGE = fileURLToPath(new URL("../src/app/trends/page.jsx", import.meta.url));
const DIALOG = fileURLToPath(new URL("../src/app/trends/TrendEmbedDialog.jsx", import.meta.url));
const CARD = fileURLToPath(new URL("../src/app/trends/TrendCard.jsx", import.meta.url));
const PLAYER = fileURLToPath(new URL("../src/app/trends/TrendPlayer.jsx", import.meta.url));
const SHORTLIST_CARD = fileURLToPath(
  new URL("../src/app/trends/ShortlistCard.jsx", import.meta.url),
);
const CSS = fileURLToPath(new URL("../src/app/globals.css", import.meta.url));

const read = (path) => fs.readFileSync(path, "utf8");

/** The rule body for one selector, with comments stripped. */
function rule(selector) {
  const css = read(CSS);
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} rule missing`);
  return css.slice(start, css.indexOf("}", start));
}

test("the page defines one handler per action and both surfaces use it", () => {
  const page = read(PAGE);

  // Exactly one definition of each.
  assert.equal((page.match(/const handleShortlist = useCallback/g) || []).length, 1);
  assert.equal((page.match(/const handleHide = useCallback/g) || []).length, 1);

  // The card calls them...
  assert.match(page, /onClick=\{\(\) => handleShortlist\(item\)\.catch/);
  assert.match(page, /onClick=\{\(\) => handleHide\(item\)\.catch/);
  // ...and so does the popup, through props rather than its own fetch.
  assert.match(page, /onShortlist=\{handleShortlist\}/);
  assert.match(page, /onHide=\{async \(item\) => \{/);

  // The dialog never fetches: no network code belongs in it.
  const dialog = read(DIALOG);
  assert.equal(/fetch\(/.test(dialog), false, "the popup must not fetch directly");
  assert.equal(/\/api\/trends/.test(dialog), false, "the popup must not name an API route");
  // It calls only the handlers it is given.
  assert.match(dialog, /onShortlist/);
  assert.match(dialog, /onHide/);
});

test("the popup reads the live row so the card behind updates", () => {
  const page = read(PAGE);
  // A click-time snapshot would keep showing "Shortlist" after the row changed.
  assert.match(page, /items\.find\(\(row\) => row\.video_id === selected\.video_id\) \|\| selected/);
});

test("worker off: the popup's Shortlist is disabled and nothing is sent", () => {
  const dialog = read(DIALOG);
  const page = read(PAGE);

  // The button is disabled by the flag, with the card's calm message as a title.
  assert.match(dialog, /disabled=\{disabled \|\| shortlisted \|\| !workerEnabled\}/);
  assert.match(dialog, /title=\{workerEnabled \? undefined : workerOffMessage\}/);

  // The handler refuses before any request, so no POST can be sent.
  const handler = page.slice(
    page.indexOf("const handleShortlist = useCallback"),
    page.indexOf("const hideTimer"),
  );
  assert.match(handler, /if \(!workerEnabled\) return null;/);
  assert.ok(
    handler.indexOf("if (!workerEnabled)") < handler.indexOf("shortlistItem("),
    "the guard must run before the request",
  );
});

test("Not relevant is reversible and never deletes a row", () => {
  const page = read(PAGE);
  const handler = page.slice(page.indexOf("const handleHide = useCallback"));
  // Hiding writes the status, not a delete.
  assert.match(handler, /status: "hidden"/);
  assert.equal(/delete|DELETE/.test(handler.slice(0, 1200)), false, "hide must not delete");
  // The undo writes "new" back.
  const undo = page.slice(page.indexOf("const undoHide = useCallback"));
  assert.match(undo, /status: "new"/);
  // The offer expires.
  assert.match(page, /HIDDEN_MESSAGE_MS = 6000/);
  assert.match(handler, /setTimeout\(\(\) => setHiddenToast\(null\), HIDDEN_MESSAGE_MS\)/);
});

test("Shortlisted and Reel hidden are announced politely", () => {
  const page = read(PAGE);
  // A polite live region carries both announcements.
  assert.match(page, /role="status" aria-live="polite" data-testid="trends-announcement"/);
  assert.match(page, /setAnnouncement\("Reel shortlisted\."\)/);
  assert.match(page, /setAnnouncement\("Reel hidden\."\)/);
  // The region is visually hidden, not a visible banner.
  assert.match(page, /className=\{TR\.srOnly\}/);
  assert.match(rule(".tr-sr-only"), /position:\s*absolute/);
});

test("the two popup buttons sit under the chips and above Open on TikTok", () => {
  const dialog = read(DIALOG);
  const chips = dialog.indexOf("<div className={TR.chipRow}>");
  const actions = dialog.indexOf("<div className={TR.popupActions}>");
  const link = dialog.indexOf("Open on TikTok");
  assert.ok(chips > 0 && actions > chips, "the actions follow the chips");
  assert.ok(link > actions, "the link follows the actions");

  // Primary Shortlist, secondary Not relevant, same icons as the card.
  assert.match(dialog, /<Download size=\{13\} \/>/);
  assert.match(dialog, /\{shortlisted \? "Shortlisted" : "Shortlist"\}/);
  assert.match(dialog, /<EyeOff size=\{13\} \/>[\s\S]{0,40}Not relevant/);
  assert.match(dialog, /data-testid="trends-popup-shortlist"/);
  assert.match(dialog, /data-testid="trends-popup-hide"/);
});

test("the popup stacks its buttons at phone width and shares the card's look", () => {
  // Two columns by default, one at <=640.
  assert.match(rule(".tr-popup-actions"), /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  const css = read(CSS);
  const mobile = css.slice(css.lastIndexOf("@media (max-width: 640px)"));
  assert.match(mobile, /\.tr-popup-actions \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  // A popup action is a .tr-btn, so it inherits the card button's type and radius.
  assert.match(read(DIALOG), /className=\{`\$\{TR\.smallButton\}/);
});

test("the Shortlist card keeps its own actions; the saved popup now mirrors the live one", () => {
  // "Play saved" / "Open on TikTok" / "Un-shortlist" live on the Shortlist CARD, which
  // opens TrendPlayer.
  const card = read(SHORTLIST_CARD);
  assert.match(card, /Play saved/);
  assert.match(card, /Open on TikTok/);
  assert.match(card, /Un-shortlist/);

  // A5 changed the rule for the POPUP: it is now at parity with the live popup, so it
  // DOES carry the same two decisions. What must stay true is that it reuses the
  // page's handlers instead of fetching, and that the live popup's own ids are not
  // duplicated inside it.
  const player = read(PLAYER);
  assert.equal(/fetch\(["']\/api\/trends\/(shortlist|items)/.test(player), false);
  assert.match(player, /onShortlist/);
  assert.match(player, /onHide/);
  assert.equal(/trends-popup-shortlist|trends-popup-hide/.test(player), false);
  // The saved copy is still the thing it plays.
  assert.match(player, /data-testid="trends-video"/);
  // And it still offers Re-download, which the live popup does not.
  assert.match(player, /data-testid="trends-popup-retry"/);
});

test("a failed action keeps the popup open and offers Retry", () => {
  const dialog = read(DIALOG);
  // The error is caught inside run(), so nothing unmounts the dialog.
  assert.match(dialog, /catch \(err\) \{/);
  assert.match(dialog, /setActionError\(\{ action, message/);
  assert.match(dialog, /data-testid="trends-popup-error"/);
  assert.match(dialog, /data-testid="trends-popup-retry"/);
  // Retry repeats the SAME action, tracked explicitly rather than guessed.
  assert.match(dialog, /onClick=\{\(\) => run\(actionError\.action, ACTIONS\[actionError\.action\]\)\}/);
  // The dialog has no onClose call inside run(): a failure must not close it.
  const runBody = dialog.slice(dialog.indexOf("async function run"), dialog.indexOf("return ("));
  assert.equal(/onClose/.test(runBody), false);
});

test("the popup's card wrapper keeps the grid card untouched", () => {
  // TrendCard gains no popup-specific prop: the actions are composed by the page.
  const card = read(CARD);
  assert.equal(/onShortlist|onHide/.test(card), false, "the shared card takes no popup logic");
  assert.match(card, /actions/);
});
