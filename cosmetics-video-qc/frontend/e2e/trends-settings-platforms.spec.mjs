/**
 * Settings -> Trends sources v2: sources grouped by platform with a category and a
 * region each, and the editable Categories panel. 1440 / 820 / 390.
 *
 * Offline: fake identity provider plus mocked routes. Any console error, page error
 * or unexpected 4xx/5xx fails the test.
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

const counts = { found: 3, hidden: 1, shortlisted: 0 };

function seeds() {
  return [
    { id: 1, term: "beauty advisor skit", kind: "search", platform: "tiktok", category: "skincare-skits", region: "global", is_active: true, counts },
    { id: 2, term: "sri lanka skincare", kind: "search", platform: "tiktok", category: "sri-lanka", region: "lk", is_active: true, counts },
    { id: 3, term: "skincare skit", kind: "youtube_search", platform: "youtube", category: "skincare-skits", region: "global", is_active: true, counts },
    { id: 5, term: "grwm", kind: "instagram_search", platform: "instagram", category: "skincare", region: "global", is_active: true, counts },
    { id: 6, term: "skincare skit", kind: "facebook_search", platform: "facebook", category: "skincare-skits", region: "global", is_active: true, counts },
    { id: 4, term: "26", kind: "youtube_chart", platform: "youtube", category: "skincare", region: "both", is_active: true, counts },
  ];
}

function categories() {
  return [
    { slug: "skincare", label: "Skincare", include_keywords: ["skincare", "serum"], exclude_keywords: ["candle"], is_active: true, sort_order: 10 },
    { slug: "skincare-skits", label: "Skincare skits", include_keywords: ["skincare skit"], exclude_keywords: [], is_active: true, sort_order: 30 },
    { slug: "sri-lanka", label: "Sri Lanka", include_keywords: ["lanka"], exclude_keywords: [], is_active: false, sort_order: 90 },
  ];
}

async function mock(page) {
  await installApiMocks(page);
  const failures = [];
  const writes = [];
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => failures.push(`pageerror: ${error.message}`));
  page.on("response", (response) => {
    if (response.status() >= 400) failures.push(`http ${response.status()}: ${response.url()}`);
  });
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => route.fulfill(json([])));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) => route.fulfill(json({
    todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20, budgetReached: false, perVideo: [],
  })));
  await page.route(/\/api\/settings(\?.*)?$/, (route) => route.fulfill(json({ brand: {}, platforms: {}, cost: {} })));
  await page.route(/\/api\/trends\/seeds(\?.*)?$/, (route) => {
    const method = route.request().method();
    if (method === "GET") return route.fulfill(json({ seeds: seeds(), categories: categories() }));
    const body = route.request().postDataJSON();
    writes.push({ route: "seeds", method, body });
    if (method === "POST") {
      return route.fulfill(json({ seed: { id: 50, ...body, is_active: true, counts: { found: 0, hidden: 0, shortlisted: 0 } } }, 201));
    }
    return route.fulfill(json({ seed: { ...seeds()[0], ...body } }));
  });
  await page.route(/\/api\/trends\/categories(\?.*)?$/, (route) => {
    const method = route.request().method();
    const body = route.request().postDataJSON();
    writes.push({ route: "categories", method, body });
    if (method === "POST") {
      return route.fulfill(json({ category: {
        slug: "hauls", label: body.label, include_keywords: body.includeKeywords,
        exclude_keywords: body.excludeKeywords, is_active: true, sort_order: 100,
      } }, 201));
    }
    const current = categories().find((cat) => cat.slug === body.slug);
    return route.fulfill(json({ category: {
      ...current,
      ...(body.isActive !== undefined ? { is_active: body.isActive } : {}),
      ...(body.label ? { label: body.label, include_keywords: body.includeKeywords, exclude_keywords: body.excludeKeywords } : {}),
    } }));
  });
  return { failures, writes };
}

async function openSources(page) {
  await page.goto("/settings");
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.getByRole("button", { name: /Trends Sources/ }).click();
  await expect(page.getByTestId("trends-sources-card")).toBeVisible();
}

async function noSidewaysScroll(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label}: page scrolls sideways`).toBeLessThanOrEqual(1);
}

test.describe("Settings -> Trends sources v2", () => {
  test("sources are grouped by platform and show category and region", async ({ page }) => {
    const { failures } = await mock(page);
    await openSources(page);

    await expect(page.getByTestId("trends-seed-platform-tiktok")).toContainText("2");
    await expect(page.getByTestId("trends-seed-platform-youtube")).toContainText("2");
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(2);
    await expect(page.getByTestId("trends-seed-meta").nth(1)).toHaveText("Search · Sri Lanka · Sri Lanka");

    await page.getByTestId("trends-seed-platform-youtube").click();
    await expect(page.getByTestId("trends-seed-row")).toHaveCount(2);
    // A chart source shows the category's name, never the raw id "26".
    await expect(page.getByTestId("trends-seed-row").nth(1)).toContainText("Most popular: Howto & Style");
    await expect(page.getByTestId("trends-seed-row").nth(1)).not.toContainText(/^26$/);
    await expect(page.getByTestId("trends-seed-meta").nth(1)).toHaveText("Trending chart · Skincare · Global + Sri Lanka");
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("Instagram sources are one word; Facebook sources are normal searches", async ({ page }) => {
    const { failures, writes } = await mock(page);
    await openSources(page);
    await expect(page.getByTestId("trends-seed-platform-instagram")).toContainText("1");
    await expect(page.getByTestId("trends-seed-platform-facebook")).toContainText("1");

    await page.getByTestId("trends-seed-platform-instagram").click();
    await expect(page.getByTestId("trends-seed-meta").first()).toHaveText("Keyword · Skincare · Global");
    await page.getByTestId("trends-seed-add").click();
    await expect(page.getByTestId("trends-seed-new-kind").locator("option")).toHaveText(["Keyword"]);
    await expect(page.getByTestId("trends-seed-new-term")).toHaveAttribute("placeholder", /One word/);
    await page.getByTestId("trends-seed-new-term").fill("skincare routine");
    await page.getByTestId("trends-seed-new-save").click();
    await expect(page.getByTestId("trends-seed-error")).toContainText("one word");
    expect(writes).toEqual([]);
    await page.getByTestId("trends-seed-new-term").fill("#SkincareRoutine");
    await page.getByTestId("trends-seed-new-save").click();
    await expect(page.getByTestId("trends-seed-notice")).toContainText(/added/i);
    expect(writes[0].body).toMatchObject({ term: "skincareroutine", kind: "instagram_search", platform: "instagram" });

    await page.getByTestId("trends-seed-platform-facebook").click();
    await page.getByTestId("trends-seed-add").click();
    await page.getByTestId("trends-seed-new-term").fill("beauty advisor skit");
    await page.getByTestId("trends-seed-new-save").click();
    await expect(page.getByTestId("trends-seed-notice")).toContainText(/added/i);
    expect(writes[1].body).toMatchObject({ term: "beauty advisor skit", kind: "facebook_search", platform: "facebook" });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("adding a YouTube chart source posts platform, kind, category and region", async ({ page }) => {
    const { failures, writes } = await mock(page);
    await openSources(page);
    await page.getByTestId("trends-seed-platform-youtube").click();
    await page.getByTestId("trends-seed-add").click();

    // YouTube offers its own kinds only.
    await expect(page.getByTestId("trends-seed-new-kind").locator("option")).toHaveText(["Search", "Trending chart"]);
    await page.getByTestId("trends-seed-new-kind").selectOption("youtube_chart");
    // A chart picks a YouTube category from a list.
    await page.getByTestId("trends-seed-new-term").selectOption("23");
    await page.getByTestId("trends-seed-new-category").selectOption("skincare-skits");
    await page.getByTestId("trends-seed-new-region").selectOption("lk");
    await page.getByTestId("trends-seed-new-save").click();

    await expect(page.getByTestId("trends-seed-notice")).toContainText(/added/i);
    expect(writes[0]).toEqual({
      route: "seeds",
      method: "POST",
      body: { term: "23", kind: "youtube_chart", platform: "youtube", category: "skincare-skits", region: "lk" },
    });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("a chart source without a category choice is refused with a plain message", async ({ page }) => {
    const { failures, writes } = await mock(page);
    await openSources(page);
    await page.getByTestId("trends-seed-platform-youtube").click();
    await page.getByTestId("trends-seed-add").click();
    await page.getByTestId("trends-seed-new-kind").selectOption("youtube_chart");
    await page.getByTestId("trends-seed-new-save").click();
    await expect(page.getByTestId("trends-seed-error")).toContainText(/Enter a search term|Choose a YouTube category/);
    expect(writes).toEqual([]);
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("editing a source can change its category and region", async ({ page }) => {
    const { failures, writes } = await mock(page);
    await openSources(page);
    await page.getByTestId("trends-seed-edit").first().click();
    await page.getByTestId("trends-seed-edit-category").selectOption("skincare");
    await page.getByTestId("trends-seed-edit-region").selectOption("both");
    await page.getByTestId("trends-seed-edit-save").click();
    await expect(page.getByTestId("trends-seed-notice")).toContainText(/updated/i);
    expect(writes[0].body).toEqual({
      seedId: 1, term: "beauty advisor skit", kind: "search", category: "skincare", region: "both",
    });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  test("categories: list, add, edit keywords, switch off, and validate", async ({ page }) => {
    const { failures, writes } = await mock(page);
    await openSources(page);
    const card = page.getByTestId("trends-categories-card");
    await expect(card.getByTestId("trends-category-row")).toHaveCount(3);
    await expect(card.getByTestId("trends-category-keywords").first()).toHaveText("skincare, serum · not: candle");

    // Switch one off (reversible; there is no delete).
    await card.getByTestId("trends-category-toggle").first().click();
    await expect(page.getByTestId("trends-category-notice")).toContainText(/switched off/i);
    expect(writes.at(-1).body).toEqual({ slug: "skincare", isActive: false });

    // A category needs a name and at least one keyword, and says so.
    await page.getByTestId("trends-category-add").click();
    await page.getByTestId("trends-category-new-save").click();
    await expect(page.getByTestId("trends-category-error")).toContainText("Enter a category name");
    await page.getByTestId("trends-category-new-label").fill("Hauls");
    await page.getByTestId("trends-category-new-save").click();
    await expect(page.getByTestId("trends-category-error")).toContainText(/at least one keyword/);

    await page.getByTestId("trends-category-new-include").fill("haul, #Sephora, haul");
    await page.getByTestId("trends-category-new-exclude").fill("ad");
    await page.getByTestId("trends-category-new-save").click();
    await expect(page.getByTestId("trends-category-notice")).toContainText(/added/i);
    await expect(card.getByTestId("trends-category-row")).toHaveCount(4);
    // Keywords are normalised before they leave the browser: lower-case, no #, no dupes.
    expect(writes.at(-1).body).toEqual({
      label: "Hauls", includeKeywords: ["haul", "sephora"], excludeKeywords: ["ad"],
    });

    // Edit keywords on an existing category.
    await card.getByTestId("trends-category-edit").nth(1).click();
    await page.getByTestId("trends-category-edit-include").fill("skincare skit, beauty skit");
    await page.getByTestId("trends-category-edit-save").click();
    await expect(page.getByTestId("trends-category-notice")).toContainText(/updated/i);
    expect(writes.at(-1).body).toEqual({
      slug: "skincare-skits", label: "Skincare skits",
      includeKeywords: ["skincare skit", "beauty skit"], excludeKeywords: [],
    });
    expect(failures, failures.join("\n")).toEqual([]);
  });

  for (const viewport of WIDTHS) {
    test(`layout at ${viewport.name}: platforms, add form and categories fit`, async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const { failures } = await mock(page);
      await openSources(page);
      await noSidewaysScroll(page, "sources");
      await page.screenshot({ path: `test-results/screens/trends-platforms/settings-sources-${viewport.name}.png`, animations: "disabled" });

      await page.getByTestId("trends-seed-platform-youtube").click();
      await page.getByTestId("trends-seed-add").click();
      await page.getByTestId("trends-seed-new-kind").selectOption("youtube_chart");
      await noSidewaysScroll(page, "add form");
      const form = await page.getByTestId("trends-seed-new").boundingBox();
      expect(form.x + form.width, "add form stays inside the viewport").toBeLessThanOrEqual(viewport.width + 1);
      await page.screenshot({ path: `test-results/screens/trends-platforms/settings-add-youtube-${viewport.name}.png`, animations: "disabled" });

      const card = page.getByTestId("trends-categories-card");
      await card.scrollIntoViewIfNeeded();
      await card.getByTestId("trends-category-edit").first().click();
      await noSidewaysScroll(page, "category editor");
      const editor = await card.getByTestId("trends-category-edit-form").boundingBox();
      expect(editor.x + editor.width, "category editor stays inside the viewport").toBeLessThanOrEqual(viewport.width + 1);
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `test-results/screens/trends-platforms/settings-categories-${viewport.name}.png`, animations: "disabled" });
      expect(failures, failures.join("\n")).toEqual([]);
    });
  }
});
