/**
 * P4.2 STEP 1 — the mojibake guard.
 *
 * The competitors page once shipped literal "â€¢", "Â·", "â†’" and "â€¦" because the file
 * was saved with the wrong encoding. This test fails if any file under src/ contains one
 * of those sequences again, or if a file starts with a UTF-8 BOM.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(import.meta.dirname, "..", "src");

// Written with code points so this file itself stays clean.
const BAD = [
  { name: "UTF-8 read as Latin-1 (dash/quote/bullet/ellipsis)", re: /\u00e2\u20ac/g },
  { name: "UTF-8 read as Latin-1 (arrow)", re: /\u00e2\u2020/g },
  { name: "double-encoded middle dot", re: /\u00c2\u00b7/g },
  { name: "double-encoded accented letter", re: /\u00c3[\u0080-\u00bf]/g },
  { name: "Unicode replacement character", re: /\u00ef\u00bf\u00bd/g },
];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(jsx?|mjs|css|json)$/.test(entry.name) ? [full] : [];
  });
}

test("no file under src contains mojibake sequences", () => {
  const offenders = [];
  for (const file of walk(SRC)) {
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      for (const { name, re } of BAD) {
        re.lastIndex = 0;
        if (re.test(line)) {
          offenders.push(`${path.relative(SRC, file)}:${index + 1} (${name}) ${line.trim().slice(0, 80)}`);
        }
      }
    }
  }
  assert.deepEqual(offenders, [], `mojibake found:\n${offenders.join("\n")}`);
});

test("no file under src starts with a UTF-8 BOM", () => {
  const offenders = walk(SRC).filter((file) => fs.readFileSync(file, "utf8").charCodeAt(0) === 0xfeff);
  assert.deepEqual(offenders.map((file) => path.relative(SRC, file)), []);
});

test("the competitors page renders the real bullet, middle dot and arrow", () => {
  const source = fs.readFileSync(path.join(SRC, "app", "competitors", "page.jsx"), "utf8");
  assert.match(source, /\u2022/); // bullet
  assert.match(source, /\u00b7/); // middle dot
  assert.match(source, /\u2192/); // arrow
  assert.match(source, /\u2026/); // ellipsis
});
