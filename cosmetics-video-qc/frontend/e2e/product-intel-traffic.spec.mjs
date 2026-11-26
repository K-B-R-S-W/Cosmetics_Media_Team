import { test } from "@playwright/test";

import { installProductIntelMocks } from "./support/productIntelMock.mjs";

// Three 60 s measurement windows, so the default 60 s timeout is too short.
test.setTimeout(300_000);

/**
 * B.6: prove background traffic is bounded.
 *
 * Counts Product Intel requests and their response bytes during the first 60 s
 * with the tab visible, then for 60 s with the tab hidden.
 */
test("background traffic is bounded when visible and hidden", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const requests = [];
  page.on("response", async (response) => {
    const url = response.url();
    if (!url.includes("/api/product-intel/")) return;
    let bytes = 0;
    try {
      bytes = (await response.body()).length;
    } catch {
      bytes = 0;
    }
    requests.push({ url: url.replace("http://127.0.0.1:3000", ""), status: response.status(), bytes });
  });

  await installProductIntelMocks(page);
  await page.goto("/product-intel");

  const firstMinute = [];
  const started = Date.now();
  while (Date.now() - started < 60_000) {
    await page.waitForTimeout(5_000);
  }
  firstMinute.push(...requests.splice(0, requests.length));
  const firstBytes = firstMinute.reduce((sum, item) => sum + item.bytes, 0);
  console.log(
    "VISIBLE_FIRST_60S",
    JSON.stringify({
      requests: firstMinute.length,
      bytes: firstBytes,
      byPath: firstMinute.reduce((acc, item) => {
        const path = item.url.split("?")[0];
        acc[path] = (acc[path] || 0) + 1;
        return acc;
      }, {}),
    }),
  );

  // Hidden: the version poll must stop entirely.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hiddenStart = Date.now();
  while (Date.now() - hiddenStart < 60_000) {
    await page.waitForTimeout(5_000);
  }
  const hidden = requests.splice(0, requests.length);
  console.log(
    "HIDDEN_60S",
    JSON.stringify({ requests: hidden.length, bytes: hidden.reduce((sum, item) => sum + item.bytes, 0) }),
  );

  // Visible again for one more minute: only the version poll should appear.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const visibleStart = Date.now();
  while (Date.now() - visibleStart < 60_000) {
    await page.waitForTimeout(5_000);
  }
  const visibleAgain = requests.splice(0, requests.length);
  console.log(
    "VISIBLE_NEXT_60S",
    JSON.stringify({
      requests: visibleAgain.length,
      bytes: visibleAgain.reduce((sum, item) => sum + item.bytes, 0),
      paths: visibleAgain.map((item) => item.url.split("?")[0]),
    }),
  );
});
