/**
 * Literal \uXXXX escape text in captions and creator names.
 *
 * The SAME fixtures are used by backend/tests/test_trends_unicode_decode.py, so the
 * two decoders cannot drift. The frontend one is what fixes rows already stored,
 * which is why there is no database backfill.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { decodeUnicodeEscapes } from "../src/lib/trends/format.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Identical to SHARED_CASES in backend/tests/test_trends_unicode_decode.py. */
const SHARED_CASES = [
  // the exact two the owner reported
  ["\\ud83d\\udd25 QUALITY YOU CAN FEEL", "\u{1F525} QUALITY YOU CAN FEEL"],
  ["\\ud83d\\ude0d", "\u{1F60D}"],
  // a lone BMP escape is a normal character
  ["\\u2764", "\u2764"],
  // a legitimate backslash must survive untouched
  ["cheap \\ product", "cheap \\ product"],
  ["C:\\videos\\new", "C:\\videos\\new"],
  // an escaped escape is not an escape sequence
  ["\\\\u0041", "\\\\u0041"],
  // not enough hex digits: left as text
  ["\\u12", "\\u12"],
  ["\\uZZZZ", "\\uZZZZ"],
  // a lone surrogate is not a character: left as the literal text it was
  ["\\ud83d", "\\ud83d"],
  ["\\udd25", "\\udd25"],
  // a high surrogate followed by a non-low escape stays literal, then decodes
  ["\\ud83d\\u0041", "\\ud83d" + "A"],
  // mixed content keeps everything around it
  ["hot \\ud83d\\udd25 drop \\u0041", "hot \u{1F525} drop A"],
];

test("the shared fixtures decode exactly", () => {
  for (const [raw, expected] of SHARED_CASES) {
    assert.equal(decodeUnicodeEscapes(raw), expected, JSON.stringify(raw));
  }
});

test("the fixture list is the same one the backend test uses", () => {
  // Reading the Python file is what makes "shared fixtures" true rather than a
  // comment: a case added on one side only fails here.
  const backend = fs.readFileSync(
    path.join(ROOT, "..", "backend", "tests", "test_trends_unicode_decode.py"),
    "utf8",
  );
  for (const [raw] of SHARED_CASES) {
    // The Python literal escapes the backslashes, so the search doubles them.
    const needle = raw.replace(/\\/g, "\\\\");
    assert.ok(
      backend.includes(`"${needle}"`),
      `backend fixtures are missing ${JSON.stringify(raw)}`,
    );
  }
});

test("it never throws, whatever it is given", () => {
  for (const value of [undefined, null, "", 0, 123, {}, []]) {
    assert.doesNotThrow(() => decodeUnicodeEscapes(value));
  }
  assert.equal(decodeUnicodeEscapes(null), "");
  assert.equal(decodeUnicodeEscapes(undefined), "");
  assert.equal(decodeUnicodeEscapes(123), "123");
});

test("a caption with no escape is returned unchanged", () => {
  const text = "the girls that get it #lipbalm";
  assert.equal(decodeUnicodeEscapes(text), text);
});

test("every surface that renders a caption or a creator name decodes it", () => {
  // The bug is visible wherever the text is painted or announced. TrendCard is the
  // ONE component that renders the caption/creator pair for both the grid and the
  // Shortlist (ShortlistCard composes it), so it is the required decoder there.
  const card = fs.readFileSync(path.join(ROOT, "src/app/trends/TrendCard.jsx"), "utf8");
  assert.match(card, /decodeUnicodeEscapes/, "TrendCard must decode the text it renders");
  // Both the visible line and the title/aria-label use the decoded value.
  assert.match(card, /title=\{caption \|\| ""\}/);
  assert.match(card, /aria-label=\{`Open \$\{caption \|\| "this reel"\}`\}/);
  assert.match(card, /initialsFor\(creator\)/);

  // The Shortlist card does NOT re-render the caption itself; it composes TrendCard.
  const shortlist = fs.readFileSync(path.join(ROOT, "src/app/trends/ShortlistCard.jsx"), "utf8");
  assert.match(shortlist, /<TrendCard/);
  assert.doesNotMatch(shortlist, /item\.caption/);

  // The two popups paint their own copy (their own aria-label and title), so each
  // must decode too.
  for (const relative of ["src/app/trends/TrendEmbedDialog.jsx", "src/app/trends/TrendPlayer.jsx"]) {
    const source = fs.readFileSync(path.join(ROOT, relative), "utf8");
    assert.match(source, /decodeUnicodeEscapes/, `${relative} must decode the text it renders`);
    assert.match(source, /aria-label=\{caption \|\|/);
    assert.match(source, /initialsFor\(creator\)/);
  }

  // The un-shortlist confirm prints the caption a third time.
  const page = fs.readFileSync(path.join(ROOT, "src/app/trends/page.jsx"), "utf8");
  assert.match(page, /title=\{decodeUnicodeEscapes\(item\.caption\)\}/);
  assert.match(page, /\{decodeUnicodeEscapes\(item\.caption\) \|\| "No caption"\}/);
});
