/**
 * P4.2 STEP 1 / P6 STEP 2a — the mojibake guard.
 *
 * The competitors page once shipped literal "â€¢", "Â·", "â†’" and "â€¦" because the file
 * was saved with the wrong encoding, and the short-video badge shipped "âš¡" because the
 * old patterns did not cover emoji mojibake. This test fails if any source file, backend
 * prompt/export string or exported text contains one of those sequences again, or if a
 * source file starts with a UTF-8 BOM.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..", "..");
const SRC = path.join(ROOT, "frontend", "src");

// Written with code points so this file itself stays clean.
const BAD = [
  { name: "UTF-8 read as Latin-1 (dash/quote/bullet/ellipsis)", re: /\u00e2\u20ac/g },
  { name: "UTF-8 read as Latin-1 (arrow)", re: /\u00e2\u2020/g },
  { name: "double-encoded middle dot", re: /\u00c2\u00b7/g },
  { name: "double-encoded accented letter", re: /\u00c3[\u0080-\u00bf]/g },
  { name: "Unicode replacement character", re: /\u00ef\u00bf\u00bd/g },
  // P6 STEP 2a: emoji and symbol mojibake, not just punctuation.
  { name: "emoji mojibake (âš / âœ / ðŸ)", re: /\u00e2[\u0161\u0153]|\u00f0[\u0178\u017d]/g },
  { name: "Latin-1 decoded after a-circumflex", re: /\u00e2[\u0080-\u00ff]/g },
  { name: "Latin-1 supplement after A-tilde", re: /\u00c3[\u0080-\u00ff]/g },
  { name: "Latin-1 supplement after A-circumflex", re: /\u00c2[\u0080-\u00ff]/g },
];

const ROOTS = [
  { dir: SRC, exts: /\.(jsx?|mjs|css|json)$/, recursive: true },
  { dir: path.join(ROOT, "backend", "prompts"), exts: /\.(txt|md)$/, recursive: true },
  { dir: path.join(ROOT, "backend", "export"), exts: /\.py$/, recursive: true },
  { dir: path.join(ROOT, "backend"), exts: /^(brand_catalog|term_catalog)\.txt$/, recursive: false },
];

function walk(dir, exts, recursive = true) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return recursive ? walk(full, exts, recursive) : [];
    return exts.test(entry.name) ? [full] : [];
  });
}

function sourceFiles() {
  return ROOTS.flatMap(({ dir, exts, recursive }) => walk(dir, exts, recursive));
}

test("no source, prompt or exported string contains mojibake sequences", () => {
  const offenders = [];
  for (const file of sourceFiles()) {
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const { name, re } of BAD) {
        re.lastIndex = 0;
        if (re.test(line)) {
          offenders.push(`${path.relative(ROOT, file)}:${index + 1} (${name}) ${line.trim().slice(0, 80)}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `mojibake found:\n${offenders.join("\n")}`);
});

test("no frontend source file starts with a UTF-8 BOM", () => {
  const offenders = walk(SRC, /\.(jsx?|mjs|css|json)$/).filter(
    (file) => fs.readFileSync(file, "utf8").charCodeAt(0) === 0xfeff,
  );
  assert.deepEqual(offenders.map((file) => path.relative(SRC, file)), []);
});

test("the competitors page renders the real bullet, middle dot and arrow", () => {
  const source = fs.readFileSync(path.join(SRC, "app", "competitors", "page.jsx"), "utf8");
  assert.match(source, /\u2022/); // bullet
  assert.match(source, /\u00b7/); // middle dot
  assert.match(source, /\u2192/); // arrow
  assert.match(source, /\u2026/); // ellipsis
});

test("the short badge uses a Unicode escape, not a literal emoji", () => {
  const source = fs.readFileSync(path.join(SRC, "app", "competitors", "page.jsx"), "utf8");
  assert.match(source, /\\u26A1/);
  assert.doesNotMatch(source, /\u26a1/);
});
