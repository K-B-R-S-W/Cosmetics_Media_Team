/**
 * Which brand vocabulary Product Intel may use in this deployment. Twin of
 * backend/product_intel/company_vocab.py (a backend test pins the two lists together).
 * The original (Cosmetics) company gets everything unchanged.
 */
import { BRAND } from "../brand.js";

/** Inserted into every new database by migrations 036, 046 and 047: Cosmetics' merges. */
export const SEEDED_ALIASES = [
  ["lorealparis", "loreal"],
  ["lorealprofessionnel", "loreal"],
  ["lorealprofessional", "loreal"],
  ["beautyjoseon", "beautyofjoseon"],
  ["purito", "puritoseoul"],
  ["axis", "axisy"],
  ["haruharu", "haruharuwonder"],
  ["victorias", "victoriassecret"],
  ["victoriasecret", "victoriassecret"],
  ["3w", "3wclinic"],
  ["4k", "4kplus"],
  ["b", "bblab"],
  ["bb", "bblab"],
  ["fade", "fadeout"],
  ["i", "idewcare"],
  ["im", "imfrom"],
  ["k", "ksecret"],
  ["qa", "qanda"],
  ["some", "somebymi"],
  ["st", "stives"],
  ["tresemm", "tresemme"],
  ["vt", "vtcosmetics"],
];

const SEEDED = new Set(SEEDED_ALIASES.map(([alias, key]) => `${alias}|${key}`));
const ORIGINAL_ONLY_RULES = new Set(["bundle_sku_prefix"]);

export function otherCompany(env = typeof process !== "undefined" ? process.env : {}, brand = BRAND) {
  const key = String(env?.COMPANY_KEY || "").trim().toLowerCase();
  if (key) return !key.startsWith("cosmetics");
  return !brand.isDefault;
}

export function ownAliases(rows, other = otherCompany()) {
  if (!other) return rows;
  return (rows || []).filter((row) => !SEEDED.has(`${row.alias_key}|${row.canonical_key}`));
}

export function ownRules(rows, other = otherCompany()) {
  if (!other) return rows;
  return (rows || []).filter((row) => !ORIGINAL_ONLY_RULES.has(row.rule_key));
}

/** Brand keys from a company profile's `brand_catalog` ("Label | variant" strings). */
export function brandKeysFromProfile(profile) {
  const compact = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  // The company's own name and website are its shop, not a brand it carries.
  const own = new Set([profile?.name, ...(Array.isArray(profile?.websites) ? profile.websites : [])].map(compact));
  const keys = new Set();
  for (const entry of Array.isArray(profile?.brand_catalog) ? profile.brand_catalog : []) {
    const label = String(entry).split("|")[0].trim();
    const key = compact(label);
    if (key && !own.has(key) && !label.startsWith("#")) keys.add(key);
  }
  return [...keys];
}
