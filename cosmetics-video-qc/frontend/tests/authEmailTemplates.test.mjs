import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const DIR = new URL("../../docs/auth-emails/", import.meta.url);
const SITE_URL = "https://analyzer.example";
const TOKEN_HASH = "sample-token-hash";

const TEMPLATES = [
  {
    file: "invite.html",
    type: "invite",
    heading: "You're invited to Video Analyzer",
    button: "Set your password",
  },
  {
    file: "recovery.html",
    type: "recovery",
    heading: "Reset your Video Analyzer password",
    button: "Reset password",
  },
];

function read(name) {
  return fs.readFileSync(new URL(name, DIR), "utf8");
}

function linkFor(type) {
  return `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=${type}`;
}

test("R9 both email templates exist with the CaptionDeck-style frames", () => {
  for (const template of TEMPLATES) {
    const html = read(template.file);
    assert.match(html, /<!doctype html>/i, template.file);
    assert.match(html, /Video Analyzer/, template.file);
    assert.match(html, /Cosmetics\.lk/, template.file);
    assert.ok(html.includes(template.heading), `${template.file} heading`);
    assert.ok(html.includes(template.button), `${template.file} button`);
    assert.ok(html.includes("This link can only be used once."), `${template.file} note`);

    // Warm beige page, white card, dark-brown header, caramel button.
    assert.match(html, /background-color:#f3eee7/, template.file);
    assert.match(html, /background-color:#ffffff/, template.file);
    assert.match(html, /background-color:#2b1a10/, template.file);
    assert.match(html, /background-color:#a9683a/, template.file);
    assert.match(html, /color:#ffffff/, template.file);
    assert.match(html, /color:#2b1f18/, template.file);
    assert.match(html, /color:#8a7a6b/, template.file);

    // Table layout, 600 px card that shrinks on a phone.
    assert.match(html, /role="presentation"/, template.file);
    assert.match(html, /<table[^>]*width="600"/, template.file);
    assert.match(html, /max-width:600px/, template.file);
    assert.match(html, /width:100%/, template.file);
    assert.match(html, /word-break:break-all/, template.file);
    assert.match(html, /font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif/, template.file);
  }

  assert.ok(read("recovery.html").includes("If you didn't ask for this, you can ignore this email."));
});

test("R9 the button and the plain text link are the exact token_hash links", () => {
  for (const template of TEMPLATES) {
    const html = read(template.file);
    const link = linkFor(template.type);
    const hrefCount = html.split(`href="${link}"`).length - 1;
    assert.equal(hrefCount, 2, `${template.file} must have the link on the button and the plain link`);
    assert.ok(html.includes(`>${link}</a>`), `${template.file} plain link text`);
    // Two hrefs plus the visible text of the plain link.
    assert.equal(html.split(link).length - 1, 3, `${template.file} token link count`);
  }
});

test("R9 the templates never use ConfirmationURL or any external asset/script", () => {
  for (const template of TEMPLATES) {
    const html = read(template.file);
    assert.doesNotMatch(html, /\{\{\s*\.ConfirmationURL\s*\}\}/, template.file);
    assert.doesNotMatch(html, /<script\b/i, template.file);
    assert.doesNotMatch(html, /<style\b/i, template.file);
    assert.doesNotMatch(html, /<link\b/i, template.file);
    assert.doesNotMatch(html, /@import/i, template.file);
    assert.doesNotMatch(html, /\bclass\s*=/i, template.file);
    assert.doesNotMatch(html, /<img\b/i, template.file);
    assert.doesNotMatch(html, /\bsrc\s*=/i, template.file);
    assert.doesNotMatch(html, /url\(/i, template.file);
  }
});

test("R9 every colour used for text or a surface is an explicit inline colour", () => {
  for (const template of TEMPLATES) {
    const html = read(template.file);
    // The body pair, the header pair, the button pair and the note colour.
    const pairs = [
      /<body[^>]*background-color:#f3eee7[^>]*color:#2b1f18/,
      /background-color:#2b1a10;[^"]*"[^>]*>[\s\S]*?color:#ffffff/,
      /bgcolor="#a9683a"[^>]*background-color:#a9683a/,
      /<a[^>]*color:#ffffff[^>]*background-color:#a9683a/,
      /color:#8a7a6b/,
    ];
    for (const pair of pairs) assert.match(html, pair, template.file);
    assert.match(html, /name="color-scheme" content="light only"/i, template.file);
    assert.match(html, /name="supported-color-schemes" content="light"/i, template.file);
  }
});

test("R9 substituting the sample values produces a valid absolute link and no leftover tokens", () => {
  for (const template of TEMPLATES) {
    const rendered = read(template.file)
      .replaceAll("{{ .SiteURL }}", SITE_URL)
      .replaceAll("{{ .TokenHash }}", TOKEN_HASH);
    assert.doesNotMatch(rendered, /\{\{/);

    const url = new URL(`${SITE_URL}/auth/confirm?token_hash=${TOKEN_HASH}&type=${template.type}`);
    assert.equal(url.origin, SITE_URL);
    assert.equal(url.pathname, "/auth/confirm");
    assert.equal(url.searchParams.get("token_hash"), TOKEN_HASH);
    assert.equal(url.searchParams.get("type"), template.type);
    assert.ok(rendered.includes(`${SITE_URL}/auth/confirm?token_hash=${TOKEN_HASH}&type=${template.type}`));
  }
});
