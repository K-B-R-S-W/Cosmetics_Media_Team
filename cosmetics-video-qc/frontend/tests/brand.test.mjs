import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBrand } from "../src/lib/brand.js";

test("no env is the original Cosmetics.lk brand with no CSS override", () => {
  const brand = buildBrand({});
  assert.equal(brand.name, "Cosmetics.lk");
  assert.equal(brand.domain, "cosmetics.lk");
  assert.equal(brand.logoSrc, "/logo.png");
  assert.equal(brand.css, "");
});

test("env sets name, logo, favicon and accent variables", () => {
  const b64 = Buffer.from("<svg/>").toString("base64");
  const brand = buildBrand({ name: "Acme", domain: "acme.test", logoSvgB64: b64, color: "#95D124", colorDeep: "#4E9A2D" });
  assert.equal(brand.name, "Acme");
  assert.equal(brand.logoSrc, `data:image/svg+xml;base64,${b64}`);
  assert.equal(brand.icons.icon, brand.logoSrc);
  assert.match(brand.css, /--accent-rgb:149, 209, 36;/);
  assert.match(brand.css, /--accent-fill:#4E9A2D;/);
});

test("invalid colours or logo text never reach the page", () => {
  const brand = buildBrand({ color: "red;}</style><script>", colorDeep: "#4E9A2D", logoSvgB64: "\"><script>" });
  assert.equal(brand.css, "");
  assert.equal(brand.logoSrc, "/logo.png");
});
