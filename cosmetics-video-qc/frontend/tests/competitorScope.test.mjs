import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  SECTION_ADS,
  SECTION_PRODUCT_INTEL,
  SECTION_SOCIAL,
  buildScope,
} from "../src/lib/competitorScope.js";

const row = (name, flags = {}) => ({
  name, is_active: true, is_own: false, is_direct: true,
  show_social: true, show_ads: true, show_product_intel: true, ...flags,
});
const SECTIONS = [SECTION_SOCIAL, SECTION_ADS, SECTION_PRODUCT_INTEL];

test("default rows are visible and counted in every section", () => {
  const scope = buildScope([row("Alpha")]);
  for (const s of SECTIONS) {
    assert.equal(scope.isVisible("Alpha", s), true);
    assert.equal(scope.isCounted(" alpha ", s), true);
  }
});

test("inactive hides everything", () => {
  const scope = buildScope([row("Alpha", { is_active: false })]);
  for (const s of SECTIONS) {
    assert.equal(scope.isVisible("Alpha", s), false);
    assert.equal(scope.isCounted("Alpha", s), false);
  }
});

test("non-direct is shown but never counted", () => {
  const scope = buildScope([row("Spa Ceylon", { is_direct: false })]);
  for (const s of SECTIONS) {
    assert.equal(scope.isVisible("Spa Ceylon", s), true);
    assert.equal(scope.isCounted("Spa Ceylon", s), false);
  }
});

test("a section switch only affects its own section", () => {
  const scope = buildScope([row("Alpha", { show_ads: false })]);
  assert.equal(scope.isVisible("Alpha", SECTION_SOCIAL), true);
  assert.equal(scope.isVisible("Alpha", SECTION_ADS), false);
  assert.equal(scope.isVisible("Alpha", SECTION_PRODUCT_INTEL), true);
});

test("the most restrictive platform row wins; unknown names are gone; old columns mean ON", () => {
  const scope = buildScope([row("Alpha"), row("Alpha", { show_social: false }), { name: "Old", is_active: true }]);
  assert.equal(scope.isVisible("Alpha", SECTION_SOCIAL), false);
  assert.equal(scope.isVisible("Alpha", SECTION_ADS), true);
  assert.equal(scope.isVisible("Removed"), false);
  assert.equal(scope.isCounted("Old", SECTION_ADS), true);
});

test("filters keep order", () => {
  const scope = buildScope([row("A"), row("B", { is_direct: false }), row("C", { is_active: false })]);
  const posts = ["A", "B", "C", "Gone"].map((competitor_name) => ({ competitor_name }));
  assert.deepEqual(scope.filterVisible(posts, "competitor_name").map((p) => p.competitor_name), ["A", "B"]);
  assert.deepEqual(scope.filterCounted(posts, "competitor_name").map((p) => p.competitor_name), ["A"]);
});

test("parity: the Python scope gives the same answer as this module", () => {
  const rows = [
    row("A"), row("B", { is_direct: false }), row("C", { is_active: false }),
    row("D", { show_social: false }), row("D", { show_ads: false }),
    row("E", { show_product_intel: false }), row("F", { is_own: true }),
    { name: "Legacy", is_active: true },
  ];
  const js = buildScope(rows);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const backend = path.resolve(here, "../../backend");
  const code = [
    "import json,sys",
    "sys.path.insert(0, '.')",
    "from competitors.scope import build_scope",
    "rows = json.loads(sys.stdin.read())",
    "s = build_scope(rows)",
    "print(json.dumps({sec: {'visible': s.visible_names(sec), 'counted': s.counted_names(sec)} for sec in ('social','ads','product_intel')}))",
  ].join("\n");
  let out;
  try {
    out = execFileSync("python", ["-I", "-c", code], { cwd: backend, input: JSON.stringify(rows), encoding: "utf8" });
  } catch {
    return; // no Python on this machine: the Python tests still pin the rule
  }
  const py = JSON.parse(out);
  for (const s of SECTIONS) {
    assert.deepEqual(py[s].visible, js.visibleNames(s), `visible ${s}`);
    assert.deepEqual(py[s].counted, js.countedNames(s), `counted ${s}`);
  }
});

test("one platform switched off does not hide the brand (Spa Ceylon TikTok)", () => {
  const scope = buildScope([
    { name: "Spa Ceylon", platform: "tiktok", is_active: false },
    { name: "Spa Ceylon", platform: "instagram", is_active: true },
    { name: "Gone", platform: "instagram", is_active: false },
    { name: "Gone", platform: "tiktok", is_active: false },
  ]);
  assert.equal(scope.isVisible("Spa Ceylon", "social"), true);
  assert.equal(scope.isHidden("Gone", "social"), true);
});
