// Suspect-match warnings for the saved matches shown on screen.
//
// A port of backend/product_intel/flags.py and the three rules it borrows
// (condition words, sizes, item-type sets). Both are run against the same cases,
// backend/tests/fixtures/suspect_flags.json. Change them together.
//
// Display only: nothing here changes a match, and nothing is written.

export const FLAG_LABELS = {
  bundle: "Bundle vs single",
  size: "Different size",
  strength: "Different strength",
  old_version: "Old version",
  expiry: "Expiry dated",
  tester: "Tester",
  sample: "Sample",
  travel: "Travel size",
  refill: "Refill",
  damaged: "Damaged",
  seal_broken: "Seal broken",
};

const CONDITION_CODES = ["tester", "sample", "travel", "refill", "damaged", "seal_broken"];

const OLD_VERSION = /\bold\s+(?:version|formula(?:tion)?|packag\w*|pack)\b/i;
const EXPIRY_DATE =
  /\bex(?:p(?:iry|ires?|d)?)?\s*[.:-]?\s*(?:(?:19|20)\d{2}\s*[/\-.]\s*\d{1,2}|\d{1,2}\s*[/\-.]\s*(?:(?:19|20)\d{2}|\d{2}))(?!\d)/i;
const MULTIPACK =
  /\b(?:twin|double|triple)[\s-]*pack\b|\bpack\s*of\s*[2-9]\b|\b[2-9]\s*x\s*\d+(?:\.\d+)?\s*(?:ml|g)\b|(?<![\w.])x\s?[2-9](?![\w.%])/i;
// "Damaged Hair Mask" names what it treats, not the state of the stock.
const TREATS_DAMAGE = /\bdamaged\s+(?:hair|skin)\b/gi;
const PERCENT = /(\d+(?:\.\d+)?)\s*%/g;
const SPF = /\bspf\s*(\d+)/gi;

const CONDITIONS = {
  bundle: /\b(set|kit|duo|trio|combo|bundle|gift)\b/i,
  tester: /\btesters?\b/i,
  sample: /\bsamples?\b/i,
  travel: /travel size|\bminis?\b/i,
  refill: /\brefills?\b/i,
  damaged: /\bdamaged\b|\bimperfect\b/i,
  seal_broken: /seal(?:ed)? broken|broken seal|box (?:seal )?broken|open(?:ed)? box/i,
  expiry: /near expiry|short expiry|expiring/i,
};

const SIZE =
  /(?<![a-z0-9.])(?:(\d+)\s*[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(fl\.?\s?oz|ml|ltrs?|litres?|liters?|l|kg|gms?|grams?|g|oz|mg|pcs?|pieces?|patches|sheets|tablets|capsules|caps|count|ct)(?![a-z])/gi;

const UNITS = {
  ml: ["ml", 1],
  floz: ["ml", 29.5735],
  g: ["g", 1],
  gm: ["g", 1],
  gms: ["g", 1],
  gram: ["g", 1],
  grams: ["g", 1],
  kg: ["g", 1000],
  oz: ["g", 28.3495],
  mg: ["g", 0.001],
};
for (const unit of ["l", "ltr", "ltrs", "litre", "litres", "liter", "liters"]) UNITS[unit] = ["ml", 1000];
for (const unit of ["pc", "pcs", "piece", "pieces", "patches", "sheets", "tablets", "capsules", "caps", "count", "ct"]) {
  UNITS[unit] = ["count", 1];
}

const ITEM_TYPES = [
  "shampoo", "conditioner", "cleanser", "toner", "serum", "moisturizer", "moisturiser", "mask",
  "scrub", "sunscreen", "essence", "ampoule", "exfoliant", "body wash", "body lotion",
  "lipstick", "foundation", "powder", "perfume",
];

const FUSED_WORDS = [
  ["skin active", "skinactive"], ["skin care", "skincare"], ["hair care", "haircare"],
  ["sun screen", "sunscreen"], ["lip balm", "lipbalm"], ["eye cream", "eyecream"],
  ["face wash", "facewash"], ["body wash", "bodywash"], ["body lotion", "bodylotion"],
];

const SPELLING_FOLDS = [
  ["moisturisers", "moisturizer"], ["moisturiser", "moisturizer"], ["moisturizers", "moisturizer"],
  ["moisturising", "moisturizing"], ["colour", "color"], ["colours", "color"],
  ["fragrance free", "fragrancefree"], ["water proof", "waterproof"], ["long lasting", "longlasting"],
  ["paraben free", "parabenfree"], ["sulphate", "sulfate"], ["sulfate free", "sulfatefree"],
  ["aluminium", "aluminum"], ["serums", "serum"], ["creams", "cream"], ["lotions", "lotion"],
  ["cleansers", "cleanser"], ["shampoos", "shampoo"], ["conditioners", "conditioner"],
  ["toners", "toner"], ["masks", "mask"],
];

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", rsquo: "'" };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] !== "#") return ENTITIES[body.toLowerCase()] ?? whole;
    const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function asciiFold(value) {
  const text = decodeEntities(String(value || "")).replace(/’/g, "'").replace(/\s+/g, " ").trim();
  return text.normalize("NFKD").replace(/[^\x00-\x7f]/g, "");
}

function normalise(value) {
  return asciiFold(value).toLowerCase().replace(/&/g, " and ").replace(/\s+/g, " ").trim();
}

/** The part of normalise_v2 that decides which item types a title names. */
function typeWords(title) {
  let text = asciiFold(title)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/ \+ /g, " and ")
    .replace(/\+/g, " ")
    .replace(/[-/\\.,:;()[\]{}_|*]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b(?:dr|st|mr|mrs|ms)\.?\s*(?=[a-z])/gi, " ");
  for (const [from, to] of [...SPELLING_FOLDS, ...FUSED_WORDS]) {
    text = text.replace(new RegExp(`\\b${from}\\b`, "g"), to);
  }
  return new Set(text.replace(/'/g, "").match(/[a-z0-9]+/g) || []);
}

function itemTypes(title) {
  const words = typeWords(title);
  return ITEM_TYPES.filter((type) => {
    const parts = type.split(" ");
    if (parts.length === 1) return words.has(type) || words.has(`${type}s`);
    return parts.every((part) => words.has(part));
  });
}

function conditions(text) {
  const value = normalise(text);
  return new Set(Object.keys(CONDITIONS).filter((name) => CONDITIONS[name].test(value)));
}

function parseSizes(text) {
  const sizes = [];
  for (const match of normalise(text).matchAll(SIZE)) {
    const [family, factor] = UNITS[match[3].toLowerCase().replace(/[\s.]/g, "")] || [];
    if (!family) continue;
    const value = Number(match[2].replace(",", ".")) * factor * (match[1] ? Number(match[1]) : 1);
    if (value > 0) sizes.push({ unit: family, value });
  }
  return sizes;
}

function sizesOf(row, title) {
  const { size_value: value, size_unit: unit } = row;
  if (value !== null && value !== undefined && unit) return [{ unit, value: Number(value) }];
  return parseSizes(title);
}

const within = (a, b, tolerance) => Math.abs(a - b) <= tolerance * Math.max(a, b);

// matching's unit-label rule (normalise.unit_label_relation): the same amount
// written in another unit (1 l, 1000 ml), or one bottle labelled g by one store
// and ml by another with the numbers within 10%.
function oneSizeByLabel(a, b) {
  const clean = (unit) => String(unit || "").toLowerCase().replace(/[\s.]/g, "");
  const [leftFamily, leftFactor] = UNITS[clean(a.unit)] || [];
  const [rightFamily, rightFactor] = UNITS[clean(b.unit)] || [];
  if (!leftFamily || !rightFamily) return false;
  const left = a.value * leftFactor;
  const right = b.value * rightFactor;
  if (leftFamily === rightFamily) return within(left, right, 0.015);
  return leftFamily !== "count" && rightFamily !== "count" && within(left, right, 0.1);
}

function sizesDiffer(left, right) {
  if (!left.length || !right.length) return false;
  return !left.some((a) =>
    right.some(
      (b) =>
        a.value > 0 && b.value > 0 &&
        ((a.unit === b.unit && within(a.value, b.value, 0.015)) || oneSizeByLabel(a, b)),
    ),
  );
}

function strengths(pattern, text) {
  return [...new Set([...text.matchAll(pattern)].map((match) => Number(match[1])))].sort((a, b) => a - b);
}

function fullTitle(row) {
  return [row.title, row.variant_text].filter(Boolean).join(" ").trim();
}

function bundleConflict(ours, theirs) {
  const ourTitle = String(ours.title || ours.product_title || "");
  const theirTitle = String(theirs.title || theirs.product_title || "");
  if (conditions(ourTitle).has("bundle") !== conditions(theirTitle).has("bundle")) return true;
  const left = itemTypes(ourTitle);
  const right = itemTypes(theirTitle);
  return left.length > 0 && right.length > 0 && left.join("|") !== right.join("|");
}

/** The flag codes for the competitor listing `theirs`, in a fixed order. */
export function suspectCodes(ours = {}, theirs = {}) {
  const ourTitle = fullTitle(ours);
  const theirTitle = fullTitle(theirs);
  const codes = [];
  if (MULTIPACK.test(ourTitle) !== MULTIPACK.test(theirTitle) || bundleConflict(ours, theirs)) {
    codes.push("bundle");
  }
  if (sizesDiffer(sizesOf(ours, ourTitle), sizesOf(theirs, theirTitle))) codes.push("size");
  for (const pattern of [PERCENT, SPF]) {
    const left = strengths(pattern, ourTitle);
    const right = strengths(pattern, theirTitle);
    if (left.length && right.length && left.join("|") !== right.join("|")) {
      codes.push("strength");
      break;
    }
  }
  if (OLD_VERSION.test(theirTitle) && !OLD_VERSION.test(ourTitle)) codes.push("old_version");
  const ourConditions = conditions(ourTitle);
  const extra = new Set([...conditions(theirTitle.replace(TREATS_DAMAGE, " "))].filter((name) => !ourConditions.has(name)));
  if (EXPIRY_DATE.test(theirTitle) || extra.has("expiry")) codes.push("expiry");
  codes.push(...CONDITION_CODES.filter((name) => extra.has(name)));
  return codes;
}

/** `[{code, label}]`, the shape the Check price panel already shows. */
export function flagsFor(codes = []) {
  return codes.map((code) => ({ code, label: FLAG_LABELS[code] || code }));
}
