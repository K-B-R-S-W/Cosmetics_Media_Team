import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { setupDom } from "./support/dom.mjs";

setupDom();
const { render, screen, fireEvent, cleanup } = await import("@testing-library/react");
const ScheduleDialog = (await import("../src/app/competitors/ScheduleDialog.jsx")).default;

after(() => cleanup());

const schedule = {
  enabled: true,
  weekday: 0,
  scanOrganic: true,
  scanAds: false,
  scanProfiles: false,
  days: 7,
  lastEnqueuedAt: null,
  lastAdsEnqueuedAt: null,
  lastProfilesEnqueuedAt: null,
};

test("the third checkbox describes the profiles cost and saves scanProfiles", () => {
  const saved = [];
  render(createElement(ScheduleDialog, {
    open: true,
    schedule,
    busy: false,
    error: null,
    onSave: (value) => saved.push(value),
    onCancel: () => {},
  }));

  const checkbox = screen.getByTestId("schedule-profiles");
  const label = checkbox.closest("label");
  assert.match(label.textContent, /Followers\/subscribers \(about \$0\.40\)/);

  fireEvent.click(checkbox);
  fireEvent.click(screen.getByTestId("schedule-save"));

  assert.equal(saved.length, 1);
  assert.equal(saved[0].scanProfiles, true);
  assert.equal(saved[0].scanAds, false);
  assert.equal(saved[0].scanOrganic, true);
});
