/**
 * RUN 9 — the styled Supabase invite and reset emails.
 *
 * The files are the source that gets pasted into the Supabase dashboard, so this
 * spec renders them with sample SiteURL/TokenHash values and checks the real
 * result: no horizontal overflow, a visible button with the exact link, and a
 * plain text link for clients that block buttons.
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, "..", "..", "docs", "auth-emails");
const SITE_URL = "https://analyzer.example";
const TOKEN_HASH = "sample-token-hash";
const SCREENS = path.join("test-results", "screens", "r9");

const TEMPLATES = [
  {
    file: "invite.html",
    type: "invite",
    button: "Set your password",
    name: "email-invite",
  },
  {
    file: "recovery.html",
    type: "recovery",
    button: "Reset password",
    name: "email-recovery",
  },
];

function render(file, type) {
  const source = fs.readFileSync(path.join(DIR, file), "utf8");
  const html = source
    .replaceAll("{{ .SiteURL }}", SITE_URL)
    .replaceAll("{{ .TokenHash }}", TOKEN_HASH);
  const link = `${SITE_URL}/auth/confirm?token_hash=${TOKEN_HASH}&type=${type}`;
  return { html, link };
}

test.beforeAll(() => {
  fs.mkdirSync(SCREENS, { recursive: true });
});

for (const template of TEMPLATES) {
  for (const width of [600, 375]) {
    test(`${template.file} renders at ${width}px with a working button and no overflow`, async ({ page }) => {
      const { html, link } = render(template.file, template.type);
      await page.setViewportSize({ width, height: 900 });
      await page.setContent(html, { waitUntil: "load" });

      const overflow = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        viewport: window.innerWidth,
      }));
      expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewport + 1);
      expect(overflow.bodyWidth).toBeLessThanOrEqual(overflow.viewport + 1);

      const button = page.getByRole("link", { name: template.button });
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute("href", link);

      const plainLink = page.getByRole("link", { name: /token_hash=/ });
      await expect(plainLink).toBeVisible();
      await expect(plainLink).toHaveAttribute("href", link);
      await expect(plainLink).toContainText("token_hash=");

      await page.screenshot({
        path: path.join(SCREENS, `${template.name}-${width}.png`),
        fullPage: true,
        animations: "disabled",
      });
    });
  }
}
