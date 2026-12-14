/**
 * Settings -> Trends sources at 1440 / 820 / 390.
 *
 * Offline: the fake identity provider plus mocked routes, matching the rest of the
 * suite. It asserts the four things the owner asked for — the list, the toggle, the
 * inline edit, and an add — plus the calm empty and error states, and that no raw
 * id is ever rendered.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const WIDTHS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "820x1180", width: 820, height: 1180 },
  { name: "390x844", width: 390, height: 844 },
];

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const SEED_TERMS = [
  "beauty advisor skit",
  "makeup counter skit",
  "retail worker skit beauty",
  "funnyretail",
  "retailtiktok beauty",
  "memecut skincare",
  "skincare meme",
  "cosmetics shop funny",
];

function seedRows() {
  return SEED_TERMS.map((term, index) => ({
    id: index + 1,
    term,
    kind: "search",
    is_active: index !== 2,
    counts: { found: index + 2, hidden: index % 2, shortlisted: index % 3 },
  }));
}

async function mockSettings(page, { seeds = seedRows(), failList = false, failDelete = false, onWrite } = {}) {
  await installApiMocks(page);

  const failures = [];
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => failures.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    const status = response.status();
    if (status >= 400 && !response.url().includes("/api/trends/seeds")) {
      failures.push(`http ${status}: ${response.url()}`);
    }
  });

  // The Settings page loads four things besides the Trends card: its own settings,
  // the competitor rows, Our brands and the cost summary. The neighbours are out of
  // scope here, so they get quiet empty answers instead of a failing request.
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => route.fulfill(json([])));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) => route.fulfill(json({
    todayTotalUsd: 0,
    monthTotalUsd: 0,
    dailyBudgetUsd: 20,
    remainingUsd: 20,
    budgetReached: false,
    perVideo: [],
  })));
  await page.route(/\/api\/settings(\?.*)?$/, (route) => route.fulfill(json({
    brand: {},
    platforms: {},
    cost: {},
  })));

  await page.route(/\/api\/trends\/seeds(\?.*)?$/, async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      return failList
        ? route.fulfill(json({ error: "Could not load the Trend sources" }, 500))
        : route.fulfill(json({ seeds }));
    }
    const body = route.request().postDataJSON?.() || {};
    onWrite?.(method, body);
    if (method === "POST") {
      return route.fulfill(json({
        seed: { id: 99, term: body.term, kind: body.kind, is_active: true, counts: { found: 0, hidden: 0, shortlisted: 0 } },
      }, 201));
    }
    if (method === "DELETE") {
      const row = seeds.find((seed) => Number(seed.id) === Number(body.seedId));
      if (failDelete) return route.fulfill(json({ error: "Could not delete the source" }, 500));
      // The real route answers 404 for an id that is not there.
      if (!row) return route.fulfill(json({ error: "Not found" }, 404));
      return route.fulfill(json({ seed: row, deleted: true }));
    }
    if (method === "PATCH") {
      const row = seeds.find((seed) => Number(seed.id) === Number(body.seedId)) || seeds[0];
      return route.fulfill(json({ seed: { ...row, ...body } }));
    }
    return route.fulfill(json({ error: "Unsupported" }, 405));
  });

  return failures;
}

async function openSources(page) {
  await page.goto("/settings");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.getByRole("button", { name: /Trends Sources/ }).click();
  await expect(page.getByTestId("trends-sources-card")).toBeVisible();
}

test.describe("Settings -> Trends sources", () => {
  test("lists the sources with counts, kind and a toggle at every width", async ({ page }) => {
    test.setTimeout(120_000);
    const failures = await mockSettings(page);

    await openSources(page);
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(8);

    // Term, per-seed counts, kind and the on/off state are all present.
    const first = page.getByTestId("trends-seed-row").first();
    await expect(first).toContainText("beauty advisor skit");
    await expect(page.getByTestId("trends-seed-counts").first()).toContainText("found");
    await expect(page.getByTestId("trends-seed-counts").first()).toContainText("shortlisted");
    await expect(page.getByTestId("trends-seed-row")).toContainText(["Search"]);

    // One source is off, and its toggle says so.
    const toggles = page.getByTestId("trends-seed-toggle");
    await expect(toggles).toHaveCount(8);
    await expect(toggles.nth(2)).toHaveAttribute("aria-pressed", "false");
    await expect(toggles.nth(0)).toHaveAttribute("aria-pressed", "true");

    // No raw id is rendered: the row's visible text is the term, the counts and the
    // kind only, and the id exists solely as a React key / request field.
    const rowTexts = await page.getByTestId("trends-seed-row").allInnerTexts();
    seedRows().forEach((seed, index) => {
      const visible = rowTexts[index];
      const term = visible.includes(seed.term);
      expect(term, `row ${index} shows its term`).toBe(true);
      // Nothing that looks like a bare uuid or a "ID 3" label.
      expect(visible).not.toMatch(/\bID\b/i);
      expect(visible).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    });

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => {
        document.querySelector('[data-testid="trends-sources-card"]')?.scrollIntoView({ block: "center" });
      });
      await page.waitForTimeout(120);
      await page.screenshot({
        path: `test-results/screens/trends/settings-sources-${viewport.name}.png`,
        animations: "disabled",
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
        `no overflow at ${viewport.width}`,
      ).toBe(true);
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("switching a source off sends isActive false and never a delete", async ({ page }) => {
    const writes = [];
    const failures = await mockSettings(page, { onWrite: (method, body) => writes.push({ method, body }) });

    await openSources(page);
    await page.getByTestId("trends-seed-toggle").first().click();
    await expect(page.getByTestId("trends-seed-notice")).toContainText(/switched off/i);

    expect(writes).toHaveLength(1);
    expect(writes[0].method).toBe("PATCH");
    expect(writes[0].body).toEqual({ seedId: 1, isActive: false });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("editing a term saves the normalised value", async ({ page }) => {
    const writes = [];
    await mockSettings(page, { onWrite: (method, body) => writes.push({ method, body }) });

    await openSources(page);
    await page.getByTestId("trends-seed-edit").first().click();
    const input = page.getByTestId("trends-seed-edit-term");
    await expect(input).toBeVisible();
    await input.fill("  Makeup  Counter Skit ");
    await page.getByTestId("trends-seed-edit-save").click();

    await expect(page.getByTestId("trends-seed-notice")).toContainText(/updated/i);
    expect(writes[0].body).toEqual({
      seedId: 1,
      term: "makeup counter skit",
      kind: "search",
      category: null,
      region: "global",
    });
  });

  test("adding a source posts the term and the kind", async ({ page }) => {
    const writes = [];
    await mockSettings(page, { onWrite: (method, body) => writes.push({ method, body }) });

    await openSources(page);
    await page.getByTestId("trends-seed-add").click();
    await page.getByTestId("trends-seed-new-term").fill("new skit idea");
    await page.getByTestId("trends-seed-new-kind").selectOption("hashtag");
    await page.getByTestId("trends-seed-new-save").click();

    await expect(page.getByTestId("trends-seed-notice")).toContainText(/added/i);
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(9);
    expect(writes[0]).toEqual({
      method: "POST",
      body: { term: "new skit idea", kind: "hashtag", platform: "tiktok", category: null, region: "global" },
    });
  });

  test("an empty list explains itself instead of showing a blank panel", async ({ page }) => {
    await mockSettings(page, { seeds: [] });
    await openSources(page);
    await expect(page.getByTestId("trends-seed-empty")).toContainText("No sources. Add one to scan.");
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(0);
    await page.screenshot({ path: "test-results/screens/trends/settings-sources-empty.png", animations: "disabled" });
  });

  test("a failed load offers Retry and stays usable", async ({ page }) => {
    await mockSettings(page, { failList: true });
    await openSources(page);
    await expect(page.getByTestId("trends-seed-load-error")).toBeVisible();
    await expect(page.getByRole("button", { name: /Retry/ })).toBeVisible();
    // Adding is still offered: only the list failed.
    await expect(page.getByTestId("trends-seed-add")).toBeEnabled();
    await page.screenshot({ path: "test-results/screens/trends/settings-sources-error.png", animations: "disabled" });
  });

  test("delete asks first, can be cancelled, and removes one row on confirm", async ({ page }) => {
    test.setTimeout(120_000);
    const writes = [];
    const failures = await mockSettings(page, { onWrite: (method, body) => writes.push({ method, body }) });

    await openSources(page);
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(8);

    // The trash shares the pencil's box: same 32px hit area.
    const trash = page.getByTestId("trends-seed-delete").first();
    const pencil = page.getByTestId("trends-seed-edit").first();
    const trashBox = await trash.boundingBox();
    const pencilBox = await pencil.boundingBox();
    expect(trashBox.width, "the trash is as wide as the pencil").toBe(pencilBox.width);
    expect(trashBox.height, "the trash is as tall as the pencil").toBe(pencilBox.height);
    expect(trashBox.width).toBeGreaterThanOrEqual(32);
    // Its accessible name quotes the term.
    await expect(trash).toHaveAttribute("aria-label", /^Delete source beauty advisor skit$/);

    // Cancel does nothing.
    await trash.click();
    const dialog = page.getByTestId("trends-seed-delete-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete this source?");
    await expect(dialog).toContainText("will no longer be searched");
    await expect(dialog).toContainText("2 reels already found stay in Trends");
    await page.screenshot({ path: "test-results/screens/trends/settings-delete-confirm.png", animations: "disabled" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes.filter((entry) => entry.method === "DELETE"), "cancel must not delete").toHaveLength(0);

    // Confirm deletes exactly that row, with only its id in the body.
    await trash.click();
    await page.getByTestId("trends-seed-delete-confirm").click();
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(7);
    await expect(page.getByTestId("trends-seed-row")).not.toContainText(["beauty advisor skit"]);
    await expect(page.getByTestId("trends-seed-notice")).toContainText(/deleted/i);
    const deletes = writes.filter((entry) => entry.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0].body).toEqual({ seedId: 1 });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("deleting the last source leaves a calm empty state", async ({ page }) => {
    await mockSettings(page, { seeds: [seedRows()[0]] });
    await openSources(page);
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(1);

    await page.getByTestId("trends-seed-delete").first().click();
    await page.getByTestId("trends-seed-delete-confirm").click();

    await expect(page.getByTestId("trends-seed-row")).toHaveCount(0);
    await expect(page.getByTestId("trends-seed-empty")).toContainText("No sources. Add one to scan.");
    // The summary never claims "0 of 0".
    await expect(page.getByTestId("trends-sources-card")).not.toContainText("0 of 0");
    await expect(page.getByTestId("trends-sources-card")).toContainText("No sources. Add one to scan.");
    // Adding is still offered, so a deleted source can come back.
    await expect(page.getByTestId("trends-seed-add")).toBeEnabled();
    await page.screenshot({ path: "test-results/screens/trends/settings-delete-empty.png", animations: "disabled" });
  });

  test("a failed delete keeps the row and shows the calm error", async ({ page }) => {
    await mockSettings(page, { failDelete: true });
    await openSources(page);
    await page.getByTestId("trends-seed-delete").first().click();
    await page.getByTestId("trends-seed-delete-confirm").click();

    // The row stays, and the failure is reported without a crash.
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(8);
    await expect(page.getByTestId("trends-seed-error")).toContainText(/could not delete/i);
    // The calm error offers Retry.
    await expect(page.getByTestId("trends-seed-error").getByRole("button", { name: /Retry/ })).toBeVisible();
    await page.screenshot({ path: "test-results/screens/trends/settings-delete-error.png", animations: "disabled" });
  });

  test("the confirm dialog is at every width and Esc closes it", async ({ page }) => {
    await mockSettings(page);
    await openSources(page);

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.getByTestId("trends-seed-delete").first().click();
      const dialog = page.getByTestId("trends-seed-delete-dialog");
      await expect(dialog).toBeVisible();

      // Fully on screen, and above the chrome.
      const box = await dialog.boundingBox();
      const view = page.viewportSize();
      expect(box.y, `the dialog starts on screen at ${viewport.width}`).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `the dialog ends on screen at ${viewport.width}`)
        .toBeLessThanOrEqual(view.height + 1);
      const onTop = await page.evaluate(() => {
        const overlay = document.querySelector(".tr-confirm-overlay");
        const hit = document.elementFromPoint(10, 10);
        return hit ? overlay === hit || overlay.contains(hit) : false;
      });
      expect(onTop, `the dialog paints above the chrome at ${viewport.width}`).toBe(true);

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `test-results/screens/trends/settings-delete-${viewport.name}.png`,
        animations: "disabled",
      });

      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
    // Focus returns to the trash button that opened it.
    await expect(page.getByTestId("trends-seed-delete").first()).toBeFocused();
  });
});
