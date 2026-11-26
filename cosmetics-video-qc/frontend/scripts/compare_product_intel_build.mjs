// Compare the built .next tree of this branch with a baseline build, both
// total and the Product Intel subset, so the Vercel storage impact is explicit.
import { readdirSync, statSync, existsSync } from "node:fs";

function files(root) {
  const out = [];
  (function walk(dir) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else out.push(full);
    }
  })(root);
  return out;
}

function size(list) {
  return list.reduce((sum, file) => sum + statSync(file).size, 0);
}

const isPi = (file) => /product-intel|productIntel/i.test(file);

// Only the bundles Vercel actually uploads: app server functions and static
// chunks. `.next/cache` and `.next/dev` are local build caches and are excluded.
const current = [
  ...files(".next/server/app"),
  ...files(".next/static/chunks"),
].filter((file) => !file.endsWith(".map"));
const baseline = [
  ...files("E:/kilo-tmp/baseline-main/cosmetics-video-qc/frontend/.next/server/app"),
  ...files("E:/kilo-tmp/baseline-main/cosmetics-video-qc/frontend/.next/static/chunks"),
].filter((file) => !file.endsWith(".map"));
const currentPi = current.filter(isPi);
const baselinePi = baseline.filter(isPi);

const rows = [
  ["current total", current.length, size(current)],
  ["baseline total", baseline.length, size(baseline)],
  ["delta total", current.length - baseline.length, size(current) - size(baseline)],
  ["current product-intel", currentPi.length, size(currentPi)],
  ["baseline product-intel", baselinePi.length, size(baselinePi)],
  ["delta product-intel", currentPi.length - baselinePi.length, size(currentPi) - size(baselinePi)],
];
for (const [label, count, bytes] of rows) {
  console.log(label.padEnd(24), String(count).padStart(6), "files", (bytes / 1024 / 1024).toFixed(2), "MB");
}

// Largest new files that are not Product Intel, to attribute the rest.
const baselineSet = new Set(baseline.map((file) => file.replace(/^E:\/kilo-tmp\/baseline-main\//, "")));
const added = current.filter((file) => !baselineSet.has(file) && !isPi(file));
const addedBySize = added
  .map((file) => [file, statSync(file).size])
  .sort((a, b) => b[1] - a[1])
  .slice(0, 8);
console.log("large non-PI additions:", addedBySize.map(([f, s]) => `${(s / 1024).toFixed(0)}KB ${f}`));
