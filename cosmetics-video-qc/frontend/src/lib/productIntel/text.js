const BRAND_ALIASES = {
  lorealparis: "loreal",
  lorealprofessionnel: "loreal",
  lorealprofessional: "loreal",
};

const GENERIC_BRANDS = new Set([
  "brand",
  "brands",
  "default",
  "unknown",
  "other",
  "others",
  "vendor",
  "sale",
  "new",
  "beauty",
  "skincare",
  "haircare",
  "bodycare",
  "makeup",
  "uncategorized",
]);

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "of",
  "in",
  "to",
  "a",
  "an",
  "by",
  "sri",
  "lanka",
  "srilanka",
  "new",
  "from",
  "paris",
]);

const UNIT_MAP = {
  ml: ["ml", 1],
  l: ["ml", 1000],
  ltr: ["ml", 1000],
  ltrs: ["ml", 1000],
  litre: ["ml", 1000],
  litres: ["ml", 1000],
  liter: ["ml", 1000],
  liters: ["ml", 1000],
  floz: ["ml", 29.5735],
  "fl. oz": ["ml", 29.5735],
  "fl oz": ["ml", 29.5735],
  g: ["g", 1],
  gm: ["g", 1],
  gms: ["g", 1],
  gram: ["g", 1],
  grams: ["g", 1],
  kg: ["g", 1000],
  oz: ["g", 28.3495],
  mg: ["g", 0.001],
  pc: ["count", 1],
  pcs: ["count", 1],
  piece: ["count", 1],
  pieces: ["count", 1],
  patches: ["count", 1],
  sheets: ["count", 1],
  tablets: ["count", 1],
  capsules: ["count", 1],
  caps: ["count", 1],
  count: ["count", 1],
  ct: ["count", 1],
};

const SIZE_RE =
  /(?<![a-z0-9.])(?:(\d+)\s*[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(fl\.?\s?oz|ml|ltrs?|litres?|liters?|l|kg|gms?|grams?|g|oz|mg|pcs?|pieces?|patches|sheets|tablets|capsules|caps|count|ct)(?![a-z])/gi;

const COUNTRIES =
  "canada|usa|uk|korea|korean|japan|france|germany|india|thailand|italy|uae|dubai|turkey|australia|china|singapore|malaysia|indonesia|spain|switzerland|europe|poland|egypt|america|england|vietnam|philippines";

export function normaliseText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(value) {
  return (normaliseText(value).replace(/'/g, "").match(/[a-z0-9]+/g) || []);
}

export function stem(word) {
  return word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
    ? word.slice(0, -1)
    : word;
}

export function brandKey(value, aliases = {}) {
  const key = normaliseText(value).replace(/[^a-z0-9]+/g, "");
  if (!key || GENERIC_BRANDS.has(key)) return "";
  return aliases[key] || BRAND_ALIASES[key] || key;
}

export function parseSizes(value) {
  const text = normaliseText(value);
  const result = [];
  const seen = new Set();
  for (const match of text.matchAll(SIZE_RE)) {
    const multiplier = match[1] ? Number(match[1]) : 1;
    const number = Number(String(match[2]).replace(",", "."));
    const rawUnit = String(match[3]).toLowerCase().replace(/[\s.]/g, "");
    const mapping = UNIT_MAP[rawUnit];
    if (!mapping || !Number.isFinite(number)) continue;
    const [unit, factor] = mapping;
    const sizeValue = Math.round(number * factor * multiplier * 1000) / 1000;
    if (sizeValue <= 0) continue;
    const key = `${unit}:${sizeValue}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ unit, value: sizeValue, text: match[0].trim() });
  }
  return result;
}

/**
 * The most useful size for a product.
 *
 * Accepts a parsed size list, a raw database row (which carries `size_value`
 * and `size_unit`), or a piece of text. The row form matters: the Price
 * Comparison passed a record, `parseSizes` cannot read an object, and every
 * product with a structured size printed an em dash.
 */
export function primarySize(value) {
  let sizes;
  if (Array.isArray(value)) {
    sizes = value;
  } else if (value && typeof value === "object") {
    if (value.size_value != null && value.size_unit) {
      sizes = [
        {
          unit: value.size_unit,
          value: Number(value.size_value),
          text: value.size_text || `${value.size_value}${value.size_unit}`,
        },
      ];
    } else {
      sizes = parseSizes(value.size_text || value.title || "");
    }
  } else {
    sizes = parseSizes(value);
  }
  return sizes.find((size) => size.unit === "ml" || size.unit === "g") || sizes[0] || null;
}

export function unitPriceLkr(priceLkr, size) {
  const price = Number(priceLkr);
  if (!Number.isFinite(price) || price <= 0 || !size) return null;
  if (size.unit !== "ml" && size.unit !== "g") return null;
  const amount = Number(size.value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round((price / amount) * 100 * 100) / 100;
}

export function sizeLabel(size) {
  if (!size) return "—";
  if (size.unit === "count") return `${size.value} pcs`;
  return `${size.value} ${size.unit}`;
}

export function titleWithoutSize(value) {
  return normaliseText(value).replace(SIZE_RE, " ");
}

export function familyKey({ brand, title }) {
  const brandPart = brandKey(brand);
  const words = tokens(titleWithoutSize(title))
    .map(stem)
    .filter((word) => !STOPWORDS.has(word) && word !== brandPart && word.length > 1)
    .slice(0, 6);
  return `${brandPart || "unknown"}|${words.join(" ")}`;
}

export function parseEdition(value) {
  const text = normaliseText(value);
  const end = new RegExp(`(?:^|[\\s\\-|(/])(${COUNTRIES})\\s*[)\\]]?\\s*$`, "i");
  const paren = new RegExp(`[\\[(]\\s*(${COUNTRIES})\\s*[\\])]`, "i");
  const match = text.match(end) || text.match(paren);
  if (!match) return null;
  const country = match[1].toLowerCase();
  if (country === "korean") return "korea";
  if (country === "america") return "usa";
  if (country === "england") return "uk";
  if (country === "dubai") return "uae";
  return country;
}

export function editionRelation(ours, theirs) {
  const left = normaliseText(ours?.country_edition || "");
  const right = normaliseText(theirs?.country_edition || "");
  if (!left && !right) return "not_stated";
  if (left && right) return left === right ? "same" : "mismatch";
  return "unverified";
}

export function variantText(row) {
  if (row?.variant_text) return String(row.variant_text);
  if (row?.options && typeof row.options === "object") {
    return Object.values(row.options).filter(Boolean).join(" ");
  }
  return "";
}

export function searchText(row) {
  return normaliseText(
    [row?.title, row?.brand, row?.brand_raw, row?.sku, row?.source_url]
      .filter(Boolean)
      .join(" "),
  );
}
