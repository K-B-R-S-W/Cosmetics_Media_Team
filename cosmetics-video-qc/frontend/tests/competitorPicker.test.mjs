import test from "node:test";
import assert from "node:assert/strict";

import {
  ALL_COMPETITORS_LABEL,
  SEARCH_THRESHOLD,
  allSelection,
  filterAdsBySelection,
  filterOptions,
  groupAdsByCompetitor,
  isAllSelected,
  noSelection,
  selectedCount,
  selectedIds,
  selectedNames,
  selectionLabel,
  selectionPayload,
  showSearch,
  toggleAll,
  toggleSelection,
} from "../src/lib/competitorPicker.js";

const OPTIONS = [
  { id: "c1", name: "Janet" },
  { id: "c2", name: "Real Cosmetics" },
  { id: "c3", name: "Spa Ceylon" },
];

test("All competitors is the default and is sent as an empty id list", () => {
  const selection = allSelection();
  assert.equal(isAllSelected(selection), true);
  assert.equal(selectionLabel(selection, OPTIONS), ALL_COMPETITORS_LABEL);
  assert.equal(selectedCount(selection, OPTIONS), 3);
  assert.deepEqual(selectedPayload(selection), []);
  assert.deepEqual(selectedPayload(noSelection()), []);
});

function selectedPayload(selection) {
  return selectionPayload(selection);
}

test("ticking inside All removes just that competitor", () => {
  const selection = toggleSelection(allSelection(), "c2", OPTIONS);
  assert.equal(isAllSelected(selection), false);
  assert.deepEqual(selectedIds(selection, OPTIONS), ["c1", "c3"]);
  assert.deepEqual(selectedNames(selection, OPTIONS), ["Janet", "Spa Ceylon"]);
  assert.equal(selectionLabel(selection, OPTIONS), "2 of 3 competitors");
  assert.deepEqual(selectionPayload(selection), ["c1", "c3"]);
});

test("a single selection shows its name", () => {
  let selection = noSelection();
  selection = toggleSelection(selection, "c1", OPTIONS);
  assert.equal(selectionLabel(selection, OPTIONS), "Janet");
  assert.equal(selectedCount(selection, OPTIONS), 1);
  // Ticking it again clears it.
  selection = toggleSelection(selection, "c1", OPTIONS);
  assert.deepEqual(selection.ids, []);
  assert.equal(selectionLabel(selection, OPTIONS), "No competitor selected");
});

test("ticking the last missing competitor goes back to All", () => {
  let selection = toggleSelection(allSelection(), "c1", OPTIONS);
  selection = toggleSelection(selection, "c3", OPTIONS);
  assert.deepEqual(selectedIds(selection, OPTIONS), ["c2"]);
  selection = toggleSelection(selection, "c1", OPTIONS);
  selection = toggleSelection(selection, "c3", OPTIONS);
  assert.equal(isAllSelected(selection), true);
  assert.deepEqual(selectionPayload(selection), []);
});

test("Select all / Clear toggles the whole list", () => {
  assert.equal(isAllSelected(toggleAll(noSelection(), OPTIONS)), true);
  assert.deepEqual(toggleAll(allSelection(), OPTIONS), { all: false, ids: [] });
});

test("the search box appears only for a long list and filters by name", () => {
  assert.equal(showSearch(OPTIONS), false);
  const many = Array.from({ length: SEARCH_THRESHOLD + 1 }, (_, index) => ({ id: `c${index}`, name: `Brand ${index}` }));
  assert.equal(showSearch(many), true);
  assert.deepEqual(filterOptions(OPTIONS, "spa").map((option) => option.id), ["c3"]);
  assert.deepEqual(filterOptions(OPTIONS, "  REAL ").map((option) => option.id), ["c2"]);
  assert.equal(filterOptions(OPTIONS, "").length, 3);
  assert.deepEqual(filterOptions(OPTIONS, "zzz"), []);
});

test("the ads are grouped by competitor with a count each", () => {
  const ads = [
    { id: "a1", competitor: "Spa Ceylon", startDate: "2026-10-01" },
    { id: "a2", competitor: "Janet", startDate: "2026-10-05" },
    { id: "a3", competitor: "Spa Ceylon", startDate: "2026-11-01" },
  ];
  const groups = groupAdsByCompetitor(ads);
  assert.deepEqual(groups.map((group) => group.competitor), ["Janet", "Spa Ceylon"]);
  assert.deepEqual(groups.map((group) => group.count), [1, 2]);
  assert.deepEqual(groups[1].ads.map((ad) => ad.id), ["a3", "a1"], "newest first inside a group");
});

test("the ads filter follows the same selection", () => {
  const ads = [
    { id: "a1", competitor: "Spa Ceylon" },
    { id: "a2", competitor: "Janet" },
  ];
  assert.equal(filterAdsBySelection(ads, allSelection(), OPTIONS).length, 2);
  const janetOnly = toggleSelection(allSelection(), "c3", OPTIONS);  // untick Spa Ceylon
  assert.deepEqual(filterAdsBySelection(ads, janetOnly, OPTIONS).map((ad) => ad.id), ["a2"]);
  assert.deepEqual(filterAdsBySelection(ads, noSelection(), OPTIONS), []);
});
