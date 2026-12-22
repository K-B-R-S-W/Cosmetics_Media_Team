import { test, expect } from "@playwright/test";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="853"><rect width="480" height="853" fill="#1f6f54"/><rect x="50" y="612" width="250" height="46" fill="none" stroke="#ef4444" stroke-width="4"/><text x="60" y="645" font-size="26" fill="#fff" font-family="sans-serif">wrongsite.lk</text></svg>`;
const IMAGE = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

const website = {
  id: "f1", title: "Wrong phone number or website", severity: "MUST_FIX", category: "text",
  timestamp: "00:30 - 00:32", image: IMAGE, recommendation: "",
  description: 'The website "wrongsite.lk" at 30.0 s is not an approved website.',
};
const unjoined = {
  id: "f2", title: "Sinhala letters not joined", severity: "RECOMMENDED", category: "text",
  timestamp: "00:01 - 00:10", image: IMAGE, recommendation: "",
  description: 'Letters that should be joined are drawn apart in "ප්\u200dරශ්න" at 1.5 s, 5.5 s, 8.5 s. Use a Sinhala font or text tool that joins them [AI-checked].',
};
const loudness = {
  id: "f3", title: "Loudness outside the delivery range", severity: "RECOMMENDED", category: "audio",
  timestamp: null, recommendation: "", description: "Integrated loudness is -18.6 LUFS, below the -17 to -11 LUFS range.",
};
const presenter = (extra) => ({
  status: "measured",
  presenters: [{
    personId: "p1", isPresenter: true, matched: true, message: "Same presenter detected. For the next video, change the presenter.",
    earlierVideos: [{ filename: "clip_a.mp4", date: "2026-12-08" }], detail: null, ...extra,
  }],
});
const REPORT = {
  success: true, jobId: "job-img", filename: "issue_images.mp4", verdict: "NEEDS_FIXES", status: "completed",
  predictionStatus: "LOCKED_MUST_FIX", mustFixCount: 1, recommendedCount: 2, strategicCount: 0,
  findings: [website, unjoined, loudness], checks: { silence: "measured" },
  classification: { contentType: "product", confidence: 92 }, prediction: null,
  intelligence: { noveltyScore: 84, presenterCluster: "Cluster_01" }, audioLoudness: null, audioTruePeak: null,
  videoEvents: [], ctaVerdict: null, runAudit: null, quality: null, warnings: [], summary: "Done.",
  presenters: presenter({ recentCount: 1, recentWindow: 1, inARow: 1 }),
};

async function openReport(page, overrides = {}) {
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(`${m.type()}: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  const json = (body) => (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(/\/api\/health\/detail(\?.*)?$/, json({ status: "ok", services: {} }));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, json({ success: true, jobs: [] }));
  await page.route(/\/api\/settings\/qc-ai-findings$/, json({ state: "off" }));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, json({
    jobs: [{
      id: "r1", job_id: "job-img", video_id: "v1", status: "completed", verdict: "NEEDS_FIXES", must_fix_count: 1,
      created_at: "2026-12-06T00:00:00Z", videos: { filename: "issue_images.mp4" }, analysis_jobs: { target_platforms: ["tiktok"] },
    }],
  }));
  await page.route(/\/api\/analyze\/job-img\/report$/, json({ ...REPORT, ...overrides }));
  await page.goto("/analyzer");
  await page.getByText("issue_images.mp4").first().click();
  await expect(page.getByTestId("findings-card")).toBeVisible();
  return problems;
}

const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

for (const [width, height] of [[1440, 900], [820, 1180], [390, 844]]) {
  test(`issue pictures: cards and enlarged view at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const problems = await openReport(page);

    await expect(page.getByTestId("finding-card")).toHaveCount(3);
    await expect(page.getByTestId("finding-image-button")).toHaveCount(2); // loudness has none
    await expect(page.getByTestId("presenter-seen-chip")).toHaveText("Also in your previous video");
    await expect(page.getByTestId("presenter-streak-chip")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
    await page.getByTestId("findings-card").screenshot({ path: info.outputPath(`cards-${width}.png`) });

    await page.getByTestId("finding-image-button").first().click();
    const dialog = page.getByTestId("finding-image-dialog");
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height).toBe(true);
    await page.screenshot({ path: info.outputPath(`enlarged-${width}.png`) });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("finding-image-button").first()).toBeFocused();
    expect(problems).toEqual([]);
  });

  test(`an old report without pictures at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const strip = ({ image: _image, ...rest }) => rest;
    const problems = await openReport(page, {
      findings: [strip(website), loudness],
      presenters: presenter({ recentCount: 3, recentWindow: 5, inARow: 2 }),
    });
    await expect(page.getByTestId("finding-card")).toHaveCount(2);
    await expect(page.getByTestId("finding-image-button")).toHaveCount(0);
    await expect(page.getByTestId("presenter-seen-chip")).toHaveText("In 3 of your previous 5 videos");
    await expect(page.getByTestId("presenter-streak-chip")).toHaveText("Previous 2 videos in a row");
    expect(await noOverflow(page)).toBe(true);
    await page.screenshot({ path: info.outputPath(`old-${width}.png`), fullPage: true });
    expect(problems).toEqual([]);
  });
}
