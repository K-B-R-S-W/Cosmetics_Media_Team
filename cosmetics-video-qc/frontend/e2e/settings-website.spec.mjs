/**
 * P5 STEP 1 — the Website column on the Settings page (rule 15).
 *
 * Edits a website, refuses an invalid one, imports BOTH file shapes and exports the new
 * shape, with screenshots at 1440x900, 1024x768 and 390x844.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

const ROWS = [
  {
    id: "c-blushme",
    name: "Blushme",
    instagram_handle: "https://www.instagram.com/blushme.lk",
    tiktok_handle: "https://www.tiktok.com/@blushme.lk",
    facebook_url: "https://facebook.com/blushme.lk",
    youtube_url: "",
    profile_url: "https://www.tiktok.com/@blushme.lk",
    website_domain: "",
    alternate_domains: [],
    search_keywords: [],
    verified_at: null,
    active: 1,
  },
  {
    id: "c-janet",
    name: "Janet",
    instagram_handle: "https://www.instagram.com/janetsrilanka",
    tiktok_handle: "https://www.tiktok.com/@janetsrilanka",
    facebook_url: "https://facebook.com/JanetSriLanka",
    youtube_url: "https://www.youtube.com/@janetsrilanka",
    profile_url: "https://facebook.com/JanetSriLanka",
    website_domain: "janet.lk",
    alternate_domains: [],
    search_keywords: [],
    verified_at: null,
    active: 1,
  },
];

const SETTINGS_PAYLOAD = {
  brand: {
    prohibitedClaims: "cure, permanent cure",
    mandatoryCta: "Shop at cosmetics.lk",
    transformationDisclaimer: "Individual results may vary.",
  },
  platforms: {
    hookWindowSec: 3,
    minSceneChanges: 2,
    targetLufs: "-14.0 LUFS",
    voiceMusicHeadroom: "+6.0 dB",
    tiktokMaxDuration: "60s max",
    reelsMaxDuration: "90s max",
    shortsMaxDuration: "60s max",
  },
  cost: {
    dailySpendCap: 20,
    monthlyBudgetCeiling: 50,
    primaryVisionModel: "gemini-3.1-pro-preview",
    transcriptionProvider: "Gemini 3.1 Pro",
    fallbackPolicy: "Single key",
  },
};

async function openSettings(page) {
  await installApiMocks(page);
  // The page replaces its whole settings object with this response, so it must be the
  // real shape (a partial payload crashes the render, which is a pre-existing
  // fragility of the page, not something P5 changes).
  await page.route(/\/api\/settings(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS_PAYLOAD) }),
  );
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ total: 0, rows: [] }) }),
  );
  const saved = [];
  // The page re-reads the table after every save, so the fake table echoes what was posted.
  const table = ROWS.map((row) => ({ ...row }));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, async (route) => {
    if (route.request().method() === "POST") {
      const posted = JSON.parse(route.request().postData() || "[]");
      saved.push(posted);
      for (const entry of posted) {
        const index = table.findIndex((row) => row.name === entry.name);
        if (index >= 0) table[index] = { ...table[index], ...entry };
        else table.push({ ...entry, id: `c-${table.length}` });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ saved: posted.length, activeIg: [], activeTt: [], activeFb: [] }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(table),
    });
  });
  // The competitor table lives in the admin-only section; this is the same flag the
  // page itself reads on mount, so no password and no auth bypass is involved.
  await page.addInitScript(() => {
    window.__qc_admin_unlocked = true;
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  await expect(page.getByTestId("competitor-website-0")).toHaveValue("");
  return saved;
}

test.describe("settings: competitor website domain", () => {
  test("the Website input saves a normalised domain at every viewport", async ({ page }) => {
    const errors = watchErrors(page);
    const saved = await openSettings(page);

    const input = page.getByTestId("competitor-website-0");
    await input.fill("https://www.Blushme.lk/shop");
    await expect.poll(() => saved.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const posted = saved[saved.length - 1][0];
    expect(posted.website_domain).toBe("blushme.lk");
    expect(posted.tiktok_handle).toBe("https://www.tiktok.com/@blushme.lk");
    // The page still posts the row it was given; the store ignores a profile_url that is
    // not a website domain, so the platform link can never be overwritten by the website.
    expect(posted.profile_url).toBe("https://www.tiktok.com/@blushme.lk");
    await expect(input).toHaveValue("blushme.lk");

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await input.scrollIntoViewIfNeeded();
      await shot(page, "step1", "settings-website");
    }
    await assertNoErrors(errors);
  });

  test("an invalid website shows an inline error and is not saved", async ({ page }) => {
    const saved = await openSettings(page);
    const input = page.getByTestId("competitor-website-0");
    await input.fill("instagram.com/blushme");
    await expect(page.getByText(/Enter a website domain like brand\.lk/i)).toBeVisible();
    expect(saved.length).toBe(0);
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "step1", "settings-website-invalid");
    }
  });

  test("P5.2: the Search keywords input saves a normalised list at every viewport", async ({ page }) => {
    const errors = watchErrors(page);
    const saved = await openSettings(page);
    const input = page.getByTestId("competitor-keywords-0");
    await expect(input).toHaveValue("");

    await input.fill("Glow Booster Facial Kit,  glow booster ,lk");
    await input.blur();
    await expect(input).toHaveValue("Glow Booster Facial Kit, glow booster");
    await expect.poll(() => saved.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const posted = saved[saved.length - 1][0];
    // The list is normalised on blur: "lk" is too short and is dropped.
    expect(posted.search_keywords).toEqual(["Glow Booster Facial Kit", "glow booster"]);
    // The website and the platform links are untouched by the new field.
    expect(posted.tiktok_handle).toBe("https://www.tiktok.com/@blushme.lk");

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await input.scrollIntoViewIfNeeded();
      await shot(page, "step1", "settings-search-keywords");
    }
    await assertNoErrors(errors);
  });

  test("imports the OLD shape (a domain in profile_url) as a website", async ({ page }) => {
    const saved = await openSettings(page);
    const oldShape = JSON.stringify([
      {
        name: "Blushme",
        profile_url: "blushme.lk/",
        instagram_handle: "https://www.instagram.com/blushme.lk",
        tiktok_handle: "https://www.tiktok.com/@blushme.lk",
        facebook_url: "https://facebook.com/blushme.lk",
        active: 1,
      },
    ]);
    await page.setInputFiles('input[type="file"]', {
      name: "competitors-old.json",
      mimeType: "application/json",
      buffer: Buffer.from(oldShape),
    });
    await expect.poll(() => saved.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const posted = saved[saved.length - 1][0];
    expect(posted.website_domain).toBe("blushme.lk");
    expect(posted.tiktok_handle).toBe("https://www.tiktok.com/@blushme.lk");
    await expect(page.getByText(/Saved 1 competitor/i)).toBeVisible();
    await shot(page, "step1", "settings-import-old-shape");
  });

  test("imports the NEW shape (website_domain + alternates)", async ({ page }) => {
    const saved = await openSettings(page);
    const newShape = JSON.stringify([
      {
        name: "Spa Ceylon",
        instagram_handle: "https://www.instagram.com/spaceylonofficial",
        tiktok_handle: "https://www.tiktok.com/@spaceylonofficial",
        facebook_url: "https://facebook.com/SpaCeylonAyurveda",
        website_domain: "lk.spaceylon.com",
        alternate_domains: ["spaceylon.com"],
        active: 1,
      },
    ]);
    await page.setInputFiles('input[type="file"]', {
      name: "competitors-new.json",
      mimeType: "application/json",
      buffer: Buffer.from(newShape),
    });
    await expect.poll(() => saved.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const posted = saved[saved.length - 1][0];
    expect(posted.website_domain).toBe("lk.spaceylon.com");
    expect(posted.alternate_domains).toEqual(["spaceylon.com"]);
    await expect(page.getByText(/Saved 1 competitor/i)).toBeVisible();
    await shot(page, "step1", "settings-import-new-shape");
  });

  test("P6: the YouTube input saves a canonical channel URL at every viewport", async ({ page }) => {
    const errors = watchErrors(page);
    const saved = await openSettings(page);
    const input = page.getByTestId("competitor-youtube-0");
    await expect(input).toHaveValue("");

    await input.fill("@blushmelk");
    await input.blur();
    await expect(input).toHaveValue("https://www.youtube.com/@blushmelk");
    await expect.poll(() => saved.length, { timeout: 10_000 }).toBeGreaterThan(0);
    const posted = saved[saved.length - 1][0];
    expect(posted.youtube_url).toBe("https://www.youtube.com/@blushmelk");

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await input.scrollIntoViewIfNeeded();
      await shot(page, "step1", "settings-youtube");
    }
    await assertNoErrors(errors);
  });

  test("P6: a YouTube link in the Instagram field is refused", async ({ page }) => {
    const saved = await openSettings(page);
    const instagram = page.getByPlaceholder("instagram.com/pagename").first();
    await instagram.fill("https://www.youtube.com/@blushmelk");
    await expect(page.getByText(/YouTube link; the Instagram field needs a Instagram link/i)).toBeVisible();
    expect(saved.length).toBe(0);
    await page.getByTestId("competitor-website-0").scrollIntoViewIfNeeded();
    await shot(page, "step1", "settings-youtube-wrong-field");
  });

  test("the export includes website_domain and never an id", async ({ page }) => {
    await openSettings(page);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /^Export$/ }).click(),
    ]);
    const stream = await download.createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const exported = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
    expect(exported).toHaveLength(2);
    expect(exported[0].website_domain).toBe("");
    expect(exported[1].website_domain).toBe("janet.lk");
    expect(exported.every((row) => !("id" in row))).toBe(true);
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "step1", "settings-export");
    }
  });
});

