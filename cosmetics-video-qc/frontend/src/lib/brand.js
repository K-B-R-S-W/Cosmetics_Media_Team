/**
 * Per-company branding, read from NEXT_PUBLIC_BRAND_* at build time. With none of the
 * variables set every value is the original Cosmetics.lk one and no CSS is injected.
 * Logos and names of other companies live in that company's deployment env, not in git.
 */
const HEX = /^#[0-9a-fA-F]{6}$/;

function channels(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function mix(hex, target, amount) {
  return `#${channels(hex)
    .map((c) => Math.round(c + (target - c) * amount).toString(16).padStart(2, "0"))
    .join("")}`;
}

export function buildBrand(env) {
  const clean = (value) => String(value || "").trim();
  const logo = clean(env.logoSvgB64);
  const logoSrc = /^[A-Za-z0-9+/]+=*$/.test(logo) ? `data:image/svg+xml;base64,${logo}` : null;
  const accent = clean(env.color);
  const deep = clean(env.colorDeep);
  let css = "";
  if (HEX.test(accent) && HEX.test(deep)) {
    const rose = mix(accent, 255, 0.3);
    css = `html:root{--accent-rgb:${channels(accent).join(", ")};--accent-pink:${accent};`
      + `--accent-fill:${deep};--accent-deep:${mix(deep, 0, 0.2)};--accent-rose:${rose};`
      + `--accent-rose-rgb:${channels(rose).join(", ")};--accent-soft:${mix(accent, 255, 0.55)};`
      + `--accent-2-rgb:${channels(deep).join(", ")};--accent-purple:${deep};--accent-purple-deep:${mix(deep, 0, 0.2)};--border-focus:rgba(${channels(accent).join(", ")}, 0.4);}`;
  }
  return {
    // The login photo is a cosmetics product shot, so another brand gets a gradient.
    authBackground: css
      ? `radial-gradient(circle at 18% 20%, rgba(${channels(accent).join(", ")}, 0.20), transparent 42%), radial-gradient(circle at 85% 82%, rgba(${channels(deep).join(", ")}, 0.28), transparent 46%), linear-gradient(#0a0b0e, #0a0b0e)`
      : 'url("/login-background.jpg")',
    isDefault: !clean(env.name),
    name: clean(env.name) || "Cosmetics.lk",
    domain: clean(env.domain) || "cosmetics.lk",
    logoSrc: logoSrc || "/logo.png",
    icons: logoSrc
      ? { icon: logoSrc, shortcut: logoSrc, apple: logoSrc }
      : { icon: [{ url: "/icon.png" }, { url: "/Favicon.png" }], shortcut: "/favicon.ico", apple: "/Favicon.png" },
    css,
  };
}

// Each variable is referenced literally so Next.js can inline it into client bundles.
export const BRAND = buildBrand({
  name: process.env.NEXT_PUBLIC_BRAND_NAME,
  domain: process.env.NEXT_PUBLIC_BRAND_DOMAIN,
  logoSvgB64: process.env.NEXT_PUBLIC_BRAND_LOGO_SVG_B64,
  color: process.env.NEXT_PUBLIC_BRAND_COLOR,
  colorDeep: process.env.NEXT_PUBLIC_BRAND_COLOR_DEEP,
});
