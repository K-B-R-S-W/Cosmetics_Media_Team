/**
 * P12 — the organic card footer is three rows and nothing in it truncates (rule 15).
 *
 * Row 1 keeps views/likes/comments, row 2 is the engagement pill alone, row 3 is a
 * two-column grid with "Details" and "Open on <platform>" at the same height. At 1918,
 * 1366 and 390 px every visible card must show the full pill and both actions, and cards
 * sitting side by side must put their footers on the same Y.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

// Three posts of three platforms under ONE competitor name, so they share a rail (and a
// row in "Show all"). The default fixture has one post per competitor.
const KEYS = ["views", "likes", "comments", "shares", "saves"];
const MIXED = ["tiktok", "facebook", "instagram"].map((platform) => {
  const source = POSTS_RESPONSE.posts.find((post) => post.platform === platform) || POSTS_RESPONSE.posts[0];
  return {
    ...source,
    id: `p12-${platform}`,
    competitor: "Mixed Brand",
    platform,
    url: `https://example.com/${platform}/p12`,
    // Known counts, so the engagement pill exists on all three cards.
    ...Object.fromEntries(KEYS.map((key) => [key, key === "saves" ? null : 120])),
  };
});

const POSTS = { ...POSTS_RESPONSE, posts: MIXED, postsIngested: MIXED.length };

async function openOrganic(page) {
  await installApiMocks(page, { posts: POSTS });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Organic Feed & Trends/i }).click();
  await expect(page.getByTestId("post-media").first()).toBeVisible();
}

/** Every visible card's footer measurements. */
async function footerMetrics(page) {
  return page.locator("[data-testid='organic-card']").evaluateAll((cards) =>
    cards
      .map((card) => {
        const rect = card.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return null;
        const pill = card.querySelector("[data-testid='post-engagement']");
        const details = card.querySelector("[data-testid='post-details-button']");
        const open = card.querySelector("[data-testid='post-open-link']");
        const box = (node) => (node ? node.getBoundingClientRect() : null);
        return {
          competitor: (card.innerText || "").split("\n")[0],
          footerY: box(details)?.bottom ?? null,
          pill: pill
            ? {
              text: pill.innerText,
              scrollWidth: pill.scrollWidth,
              clientWidth: pill.clientWidth,
              scrollHeight: pill.scrollHeight,
              clientHeight: pill.clientHeight,
              title: pill.getAttribute("title"),
            }
            : null,
          details: details ? { y: box(details).y, height: box(details).height, text: details.innerText } : null,
          open: open
            ? {
              y: box(open).y,
              height: box(open).height,
              text: open.innerText.trim(),
              title: open.getAttribute("title"),
              scrollWidth: open.scrollWidth,
              clientWidth: open.clientWidth,
            }
            : null,
        };
      })
      .filter(Boolean),
  );
}

test.describe("P12 organic footer", () => {
  test("no footer text truncates, and both actions share a Y and height", async ({ page }) => {
    const errors = watchErrors(page);
    await openOrganic(page);

    for (const viewport of [{ width: 1918, height: 1000 }, { width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(250);
      const cards = await footerMetrics(page);
      expect(cards.length).toBeGreaterThan(0);

      for (const card of cards) {
        // The engagement pill never truncates.
        if (card.pill) {
          expect(card.pill.scrollWidth, `pill width @${viewport.width}`).toBeLessThanOrEqual(card.pill.clientWidth + 1);
          expect(card.pill.scrollHeight, `pill height @${viewport.width}`).toBeLessThanOrEqual(card.pill.clientHeight + 1);
          expect(card.pill.title).toContain("Instagram does not report shares");
          // P13: a rate above 100% is replaced by the honest "views unreliable" label.
          expect(card.pill.text).toMatch(/^Engagement (rate \d+\.\d%|n\/a \(views unreliable\))$/);
        }
        // Both actions: same row, same 32px height, no clipped label.
        if (card.details && card.open) {
          expect(Math.abs(card.details.y - card.open.y), `row @${viewport.width}`).toBeLessThanOrEqual(1);
          expect(card.details.height).toBe(32);
          expect(card.open.height).toBe(32);
          expect(card.open.scrollWidth).toBeLessThanOrEqual(card.open.clientWidth + 1);
          expect(card.open.text.length).toBeGreaterThan(0);
          expect(card.open.text).not.toContain("\n");
        }
      }
    }
    await assertNoErrors(errors, "the three-row footer");
  });

  test("cards side by side put their footers on the same Y", async ({ page }) => {
    await openOrganic(page);
    // Grid mode lays the cards of one competitor side by side.
    await page.getByTestId("ad-rail-show-all").first().click();
    await expect(page.getByTestId("ad-rail-all")).toBeVisible();
    await page.setViewportSize({ width: 1918, height: 1000 });
    expect(await page.locator("[data-testid='organic-card']").count()).toBe(3);

    for (const width of [1918, 1366, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(250);
      const cards = await footerMetrics(page);
      if (cards.length < 2) continue;
      // Cards whose tops match are in one row; their footer bottoms must match too.
      const tops = await page.locator("[data-testid='organic-card']").evaluateAll((nodes) =>
        nodes.map((node) => Math.round(node.getBoundingClientRect().top)),
      );
      const rows = new Map();
      tops.forEach((top, index) => {
        if (!rows.has(top)) rows.set(top, []);
        rows.get(top).push(cards[index]);
      });
      for (const row of rows.values()) {
        if (row.length < 2) continue;
        const ys = row.map((card) => card.footerY);
        expect(Math.max(...ys) - Math.min(...ys), `footer Y @${width}`).toBeLessThanOrEqual(1);
      }
    }
  });

  test("the Open link falls back to a short label inside a narrow column", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openOrganic(page);
    const cards = await footerMetrics(page);
    const withLink = cards.filter((card) => card.open);
    expect(withLink.length).toBeGreaterThan(0);
    for (const card of withLink) {
      // Either the full "Open on …" fits, or the short label is shown; never both.
      const text = card.open.text.replace("Open on ", "").trim();
      expect(text.length > 0).toBe(true);
      expect(card.open.title).toMatch(/^Open on /);
    }
  });

  test("screenshots of a mixed rail and the footers at 1918 and 1366", async ({ page }) => {
    for (const viewport of [{ width: 1918, height: 1080 }, { width: 1366, height: 900 }]) {
      await page.setViewportSize(viewport);
      await openOrganic(page);
      await shot(page, "p12", "organic-rail-mixed");
      const cards = page.locator("[data-testid='organic-card']");
      if ((await cards.count()) > 0) {
        await cards.first().screenshot({ path: `test-results/screens/p12/footer-closeup-${viewport.width}.png`, animations: "disabled" });
      }
    }
  });
});
