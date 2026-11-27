"""Normalisation rules shared by extraction, matching and the UI.

Pure functions only. No network and no database access.
"""

from __future__ import annotations

import html as html_lib
import re
import unicodedata
from typing import Any, Iterable

DEFAULT_BRAND_ALIASES = {
    # The 31 priority brands (CHECKPOINT 11 C.2). Each alias maps the spellings
    # the stores actually use onto one key, so a brand view never splits in two
    # because one store wrote "L'Oréal" and another "Loreal Paris".
    "anua": "anua",
    "arencia": "arencia",
    "aveeno": "aveeno",
    "axisy": "axisy",
    "axiy": "axisy",
    "cantu": "cantu",
    "centella": "centella",
    "centellamadagascar": "centella",
    # SKIN1004 is its own brand, not a spelling of "Centella": mapping it would
    # hide 200+ offers under the wrong name in Brand Presence.
    "skin1004": "skin1004",
    "skin 1004": "skin1004",
    "centellian24": "centellian24",
    "centellian": "centellian24",
    "drjart": "centellian24",
    "cerave": "cerave",
    "cerav": "cerave",
    "cera ve": "cerave",
    "cetaphil": "cetaphil",
    "cosrx": "cosrx",
    "dralthea": "dralthea",
    "draltheaphilosophy": "dralthea",
    "draltheashop": "dralthea",
    "garnier": "garnier",
    "glutawhite": "glutawhite",
    "glutawhiteskin": "glutawhite",
    "jovees": "jovees",
    "joveesherbal": "jovees",
    "keune": "keune",
    "kunne": "keune",
    "ksecret": "ksecret",
    "ksecretbymuk": "ksecret",
    "larocheposay": "larocheposay",
    "laroche": "larocheposay",
    "lrp": "larocheposay",
    "loreal": "loreal",
    "lorealparis": "loreal",
    "lorealprofessionnel": "loreal",
    "lorealprofessional": "loreal",
    "lorealelseve": "loreal",
    "loreale": "loreal",
    "medicube": "medicube",
    "medicubeofficial": "medicube",
    "mielle": "mielle",
    "mielleorganics": "mielle",
    "neutrogena": "neutrogena",
    "nivea": "nivea",
    "ogx": "ogx",
    "ogxbeauty": "ogx",
    "olay": "olay",
    "olifair": "olifair",
    "oliflair": "olifair",
    "palmers": "palmers",
    "palmerscocoa": "palmers",
    "savol": "savol",
    "savolsrilanka": "savol",
    "spaceylon": "spaceylon",
    "stives": "stives",
    "st ives": "stives",
    "stive": "stives",
    "theordinary": "theordinary",
    "ordinary": "theordinary",
    "tresemme": "tresemme",
    "tresem": "tresemme",
    "tresemmé": "tresemme",
    "vaseline": "vaseline",
    "vaselin": "vaseline",
}

# Words that are a product category, a condition or a marketing word, never a
# brand. They are mapped to Unbranded/Unknown instead of becoming a brand row.
GENERIC_BRANDS = {
    "brand",
    "brands",
    "default",
    "unknown",
    "unbranded",
    "other",
    "others",
    "vendor",
    "sale",
    "new",
    "newarrivals",
    "beauty",
    "skincare",
    "skin",
    "haircare",
    "hair",
    "bodycare",
    "body",
    "makeup",
    "uncategorized",
    "wholesale",
    "cosmetic",
    "cosmetics",
    "cosmeticslk",
    "serum",
    "cream",
    "lotion",
    "shampoo",
    "conditioner",
    "cleanser",
    "mask",
    "sunscreen",
    "sunblock",
    "toner",
    "oil",
    "gel",
    "kit",
    "set",
    "gift",
    "voucher",
    "egift",
    "giftcard",
    "sample",
    "tester",
    "refill",
    "mini",
    "travel",
    "women",
    "men",
    "unisex",
    "kids",
    "baby",
    "trending",
    "bestseller",
    "best",
    "top",
    "all",
    "item",
    "items",
    "product",
    "products",
}

# A brand field that is really the store's own name (or its domain) must never
# become a brand. The list covers every configured competitor plus the shapes a
# domain takes ("libertystore.lk", "LibertyStore.lk", "libertystore-lk").
STORE_BRAND_TOKENS = {
    "angelsbeauty",
    "angelsbeautylk",
    "beautyharbour",
    "beautyharbourlk",
    "blushme",
    "blushmelk",
    "cosmeticslk",
    "essentialslk",
    "essentials",
    "glowskin",
    "glowskinlk",
    "glowskinlkcom",
    "hibeauty",
    "hibeautylk",
    "janet",
    "janetlk",
    "kikibeauty",
    "kikibeautylk",
    "libertystore",
    "libertystorelk",
    "spaceylon",
    "spaceyloncom",
    "luxessebeauty",
    "luxessebeautylk",
    "naturalcosmetics",
    "naturalcosmeticslk",
    "naturalcosmeticslkcom",
    "orionxoxo",
    "orionxoxolk",
    "realcosmetics",
    "realcosmeticslk",
    "runrabbit",
    "runrabbitlk",
    "watsans",
    "watsanslk",
    "watsons",
    "watsonslk",
}

# A brand store sells its own label, so that label IS a brand. Spa Ceylon's feed
# puts "Spa Ceylon Sri Lanka" in the brand field of every product; mapping it to
# the real brand keeps the catalogue visible in Brand Presence instead of
# deleting it as a store name.
BRAND_STORE_ALIASES = {
    "spaceylonsrilanka": "spaceylon",
    "spaceylonlk": "spaceylon",
    "spaceylonofficial": "spaceylon",
}

# A brand that is only a quantity ("12pcs", "1 pc", "100ml") is not a brand.
QUANTITY_BRAND_RE = re.compile(
    r"^\s*(?:(\d+)\s*[x\u00d7]\s*)?(\d+(?:[.,]\d+)?)\s*"
    r"(fl\.?\s?oz|ml|ltrs?|litres?|liters?|l|kg|gms?|grams?|g|oz|mg|"
    r"pcs?|pieces?|patches|sheets|tablets|capsules|caps|count|ct)"
    r"(?:\s*(?:set|pack|combo))?\s*$",
    re.I,
)

UNKNOWN_BRAND_LABEL = "Unbranded/Unknown"
UNKNOWN_BRAND_KEY = "unbrandedunknown"

STOPWORDS = {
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
}

COUNTRY_CANON = {
    "korean": "korea",
    "america": "usa",
    "england": "uk",
    "dubai": "uae",
}

COUNTRIES = (
    "canada|usa|uk|korea|korean|japan|france|germany|india|thailand|italy|uae|"
    "dubai|turkey|australia|china|singapore|malaysia|indonesia|spain|switzerland|"
    "europe|poland|egypt|america|england|vietnam|philippines"
)
COUNTRY_END_RE = re.compile(rf"(?:^|[\s\-\u2013|(/])({COUNTRIES})\s*[)\]]?\s*$", re.I)
COUNTRY_PAREN_RE = re.compile(rf"[\(\[]\s*({COUNTRIES})\s*[\)\]]", re.I)

CONDITION_PATTERNS = {
    "bundle": re.compile(r"\b(set|kit|duo|trio|combo|bundle|gift)\b", re.I),
    "tester": re.compile(r"\btesters?\b", re.I),
    "sample": re.compile(r"\bsamples?\b", re.I),
    "travel": re.compile(r"travel size|\bminis?\b", re.I),
    "refill": re.compile(r"\brefills?\b", re.I),
    "damaged": re.compile(r"\bdamaged\b|\bimperfect\b", re.I),
    "seal_broken": re.compile(
        r"seal(?:ed)? broken|broken seal|box (?:seal )?broken|open(?:ed)? box",
        re.I,
    ),
    "expiry": re.compile(r"near expiry|short expiry|expiring", re.I),
}

SIZE_RE = re.compile(
    r"(?<![a-z0-9.])(?:(\d+)\s*[x\u00d7]\s*)?(\d+(?:[.,]\d+)?)\s*"
    r"(fl\.?\s?oz|ml|ltrs?|litres?|liters?|l|kg|gms?|grams?|g|oz|mg|"
    r"pcs?|pieces?|patches|sheets|tablets|capsules|caps|count|ct)(?![a-z])",
    re.I,
)

UNIT_MAP = {
    "ml": ("ml", 1.0),
    "l": ("ml", 1000.0),
    "ltr": ("ml", 1000.0),
    "ltrs": ("ml", 1000.0),
    "litre": ("ml", 1000.0),
    "litres": ("ml", 1000.0),
    "liter": ("ml", 1000.0),
    "liters": ("ml", 1000.0),
    "floz": ("ml", 29.5735),
    "fl. oz": ("ml", 29.5735),
    "fl oz": ("ml", 29.5735),
    "g": ("g", 1.0),
    "gm": ("g", 1.0),
    "gms": ("g", 1.0),
    "gram": ("g", 1.0),
    "grams": ("g", 1.0),
    "kg": ("g", 1000.0),
    "oz": ("g", 28.3495),
    "mg": ("g", 0.001),
    "pc": ("count", 1.0),
    "pcs": ("count", 1.0),
    "piece": ("count", 1.0),
    "pieces": ("count", 1.0),
    "patches": ("count", 1.0),
    "sheets": ("count", 1.0),
    "tablets": ("count", 1.0),
    "capsules": ("count", 1.0),
    "caps": ("count", 1.0),
    "count": ("count", 1.0),
    "ct": ("count", 1.0),
}


def clean_text(value: Any) -> str:
    """Decode HTML entities and collapse whitespace.

    Shopify and WooCommerce titles sometimes contain literal entities such as
    ``&#038;``. Decoding once here keeps the stored title, the visible UI and the
    matcher consistent.
    """
    text = html_lib.unescape(str(value or ""))
    text = text.replace("\u00a0", " ").replace("\u2019", "'")
    return re.sub(r"\s+", " ", text).strip()


def ascii_fold(text: Any) -> str:
    value = unicodedata.normalize("NFKD", str(text or ""))
    return value.encode("ascii", "ignore").decode("ascii")


def normalise_text(text: Any) -> str:
    value = ascii_fold(clean_text(text)).lower().replace("&", " and ")
    value = value.replace("\u2019", "'").replace("\u2018", "'")
    value = re.sub(r"\s+", " ", value).strip()
    return value


def tokenise(text: Any) -> list[str]:
    return re.findall(r"[a-z0-9]+", normalise_text(text).replace("'", ""))


def brand_key(raw: Any, aliases: dict[str, str] | None = None) -> str:
    """Canonical brand key, or "" when the value is not a brand.

    A quantity ("12pcs", "100ml"), a store name or domain, or a single generic
    category word is not a brand. Returning "" means "Unbranded/Unknown": the
    caller excludes such a row from brand views instead of inventing a brand
    called "12pcs" or "LibertyStore.lk".

    A brand store's own label is the exception, and is mapped to that brand.
    """
    text = str(raw or "").strip()
    if not text:
        return ""
    if QUANTITY_BRAND_RE.match(text):
        return ""
    value = re.sub(r"[^a-z0-9]+", "", normalise_text(raw))
    if not value:
        return ""
    if value in BRAND_STORE_ALIASES:
        return BRAND_STORE_ALIASES[value]
    if value in GENERIC_BRANDS or value in STORE_BRAND_TOKENS:
        return ""
    table = dict(DEFAULT_BRAND_ALIASES)
    table.update(aliases or {})
    return table.get(value, value)


def brand_display(key: str) -> str:
    """A friendly label for a brand key, never an internal key."""
    if not key:
        return UNKNOWN_BRAND_LABEL
    return " ".join(part.capitalize() for part in re.split(r"[^a-z0-9]+", key) if part)


def parse_sizes(text: Any) -> list[dict[str, Any]]:
    value = normalise_text(text)
    sizes: list[dict[str, Any]] = []
    seen = set()
    for match in SIZE_RE.finditer(value):
        multiplier = int(match.group(1)) if match.group(1) else 1
        number = float(match.group(2).replace(",", "."))
        raw_unit = re.sub(r"[\s.]", "", match.group(3).lower())
        family, factor = UNIT_MAP.get(raw_unit, ("", 0.0))
        if not family:
            continue
        amount = round(number * factor * multiplier, 3)
        if amount <= 0:
            continue
        key = (family, amount)
        if key in seen:
            continue
        seen.add(key)
        sizes.append(
            {
                "unit": family,
                "value": amount,
                "text": match.group(0).strip(),
            }
        )
    return sizes


def primary_size(text_or_sizes: Any) -> dict[str, Any] | None:
    sizes = text_or_sizes if isinstance(text_or_sizes, list) else parse_sizes(text_or_sizes)
    for size in sizes:
        if size["unit"] in ("ml", "g"):
            return size
    return sizes[0] if sizes else None


def unit_price_lkr(price_lkr: float | None, size: dict[str, Any] | None) -> float | None:
    if price_lkr is None or not size:
        return None
    amount = float(size.get("value") or 0)
    if amount <= 0 or size.get("unit") not in ("ml", "g"):
        return None
    return round((float(price_lkr) / amount) * 100.0, 2)


def parse_edition(text: Any) -> str | None:
    value = normalise_text(text)
    match = COUNTRY_END_RE.search(value)
    if match:
        return COUNTRY_CANON.get(match.group(1).lower(), match.group(1).lower())
    match = COUNTRY_PAREN_RE.search(value)
    if match:
        return COUNTRY_CANON.get(match.group(1).lower(), match.group(1).lower())
    return None


def condition_flags(text: Any) -> frozenset[str]:
    value = normalise_text(text)
    return frozenset(
        name for name, pattern in CONDITION_PATTERNS.items() if pattern.search(value)
    )


def significant_numbers(text: Any) -> frozenset[str]:
    value = normalise_text(text)
    value = SIZE_RE.sub(" ", value)
    numbers = set()
    for match in re.finditer(r"\b(?:spf\s*)?(\d{1,4})(?:\s*%)?", value, re.I):
        token = match.group(0).replace(" ", "").lower()
        if token.endswith("%"):
            token = token[:-1]
        numbers.add(token)
    return frozenset(numbers)


def title_features(raw_title: Any, brand: str | None = None) -> dict[str, Any]:
    value = normalise_text(raw_title)
    if brand:
        brand_tokens = tokenise(brand)
        for token in brand_tokens:
            value = re.sub(rf"\b{re.escape(token)}\b", " ", value)
    sizes = parse_sizes(value)
    edition = parse_edition(raw_title)
    name_value = SIZE_RE.sub(" ", value)
    tokens = [
        stem(token)
        for token in tokenise(name_value)
        if token not in STOPWORDS and token not in set(tokenise(brand or ""))
    ]
    return {
        "tokens": tokens,
        "sizes": sizes,
        "edition": edition,
        "conditions": condition_flags(raw_title),
        "numbers": significant_numbers(value),
    }


def stem(word: str) -> str:
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def size_matches(left: Iterable[dict[str, Any]], right: Iterable[dict[str, Any]]) -> bool | None:
    left_sizes = list(left or [])
    right_sizes = list(right or [])
    if not left_sizes or not right_sizes:
        return None
    for a in left_sizes:
        for b in right_sizes:
            if a.get("unit") != b.get("unit"):
                continue
            av = float(a.get("value") or 0)
            bv = float(b.get("value") or 0)
            if av > 0 and bv > 0 and abs(av - bv) <= 0.015 * max(av, bv):
                return True
    return False


def valid_gtin(raw: Any) -> str | None:
    text = re.sub(r"[\s-]+", "", str(raw or ""))
    if not text.isdigit() or len(text) not in (8, 12, 13, 14):
        return None
    digits = [int(ch) for ch in text]
    check = digits[-1]
    body = digits[:-1]
    total = 0
    for index, digit in enumerate(reversed(body)):
        total += digit * (3 if index % 2 == 0 else 1)
    return text if (10 - total % 10) % 10 == check else None


def gtin_from_sku(sku: Any) -> str | None:
    """Return the GTIN embedded in an SKU, or None.

    Several Shopify stores (essentials.lk, libertystore.lk) keep the barcode in
    the variant SKU rather than the ``barcode`` field. Only a checksum-valid
    GTIN is accepted, so an ordinary SKU is never mistaken for a barcode.
    """
    return valid_gtin(sku)


def effective_price(regular: float | None, sale: float | None) -> float | None:
    if sale is not None and sale > 0:
        return sale
    if regular is not None and regular > 0:
        return regular
    return None


def stock_state(available: Any) -> str:
    if available is True:
        return "in_stock"
    if available is False:
        return "out_of_stock"
    return "unknown"


def currency_is_lkr(currency: Any) -> bool:
    return str(currency or "").strip().upper() == "LKR"


def exclusion_reason(record: dict[str, Any], rules: Iterable[dict[str, Any]]) -> str | None:
    """Return the reason a record is excluded, or None."""
    title = str(record.get("title") or "")
    sku = str(record.get("sku") or "")
    price = record.get("effective_price_lkr")
    currency = record.get("currency")
    manual = record.get("manual_exclusion_reason")

    if manual:
        return str(manual)
    for rule in rules:
        if rule.get("is_active") is False:
            continue
        rule_type = str(rule.get("rule_type") or "")
        pattern = str(rule.get("pattern") or "")
        reason = str(rule.get("reason") or rule_type or "excluded")
        if rule_type == "sku_prefix" and pattern and sku.upper().startswith(pattern.upper()):
            return reason
        if rule_type in ("title_regex", "non_product") and pattern:
            try:
                if re.search(pattern, title, re.I):
                    return reason
            except re.error:
                continue
        if rule_type == "zero_price" and (price is None or float(price or 0) <= 0):
            return reason
        if rule_type == "non_lkr" and currency and not currency_is_lkr(currency):
            return reason
    return None


PRODUCT_FORMS = {
    "cleanser",
    "cleansing",
    "wash",
    "foam",
    "toner",
    "serum",
    "ampoule",
    "essence",
    "lotion",
    "cream",
    "moisturizer",
    "moisturiser",
    "mask",
    "scrub",
    "exfoliant",
    "shampoo",
    "conditioner",
    "oil",
    "balm",
    "lipstick",
    "foundation",
    "powder",
    "perfume",
    "sunscreen",
    "patch",
    "patches",
    "tablets",
    "capsules",
}
PRODUCT_FORM_GROUPS = [
    {"cleanser", "cleansing", "wash", "foam"},
    {"toner"},
    {"serum", "ampoule", "essence"},
    {"lotion", "cream", "moisturizer", "moisturiser"},
    {"mask"},
    {"scrub", "exfoliant"},
    {"shampoo"},
    {"conditioner"},
    {"oil"},
    {"sunscreen"},
    {"patch", "patches"},
    {"tablets", "capsules"},
]


def product_forms(text: Any) -> frozenset[str]:
    words = set(tokenise(text))
    groups = set()
    for index, group in enumerate(PRODUCT_FORM_GROUPS):
        if words & group:
            groups.add(str(index))
    return frozenset(groups)


def forms_conflict(left: Any, right: Any) -> bool:
    """True when both sides name a product form and the groups differ."""
    left_forms = product_forms(left)
    right_forms = product_forms(right)
    return bool(left_forms and right_forms and not (left_forms & right_forms))


PRODUCT_WORDS = {
    "serum",
    "cream",
    "wash",
    "cleanser",
    "toner",
    "lotion",
    "shampoo",
    "conditioner",
    "mask",
    "sunscreen",
    "spf",
    "oil",
    "gel",
    "balm",
    "lipstick",
    "foundation",
    "powder",
    "perfume",
    "mist",
    "body",
    "face",
    "hair",
    "skin",
    "care",
    "treatment",
    "solution",
    "essence",
    "ampoule",
    "moisturizer",
    "moisturiser",
    "exfoliant",
    "scrub",
    "patch",
    "patches",
    "pads",
    "tablets",
    "capsules",
}


def infer_brand_raw(
    title: Any,
    vendor: Any,
    *,
    store_label: str = "",
    brand_source: str = "unknown",
) -> str | None:
    """Best available brand label for a store row.

    A reliable vendor/taxonomy/JSON-LD brand wins. A title-derived store takes
    the leading title tokens until a product word. The caller still records
    ``brand_source`` on the store, so a weaker derivation is never presented as
    a vendor field.
    """
    vendor_key = brand_key(vendor)
    label_key = brand_key(store_label)
    if vendor_key and vendor_key != label_key and brand_source in (
        "vendor",
        "brand_taxonomy",
        "jsonld_brand",
    ):
        return str(vendor).strip()
    if vendor_key and vendor_key != label_key:
        return str(vendor).strip()
    tokens = [token for token in tokenise(title) if token not in STOPWORDS]
    if not tokens or tokens[0] in PRODUCT_WORDS:
        return None
    if tokens[0] in {"dr", "skin", "real", "glow", "nature", "beauty"} and len(tokens) > 1:
        return " ".join(tokens[:2])
    return tokens[0]


def normalise_option_map(options: dict[str, Any] | None) -> dict[str, str]:
    if not isinstance(options, dict):
        return {}
    return {
        str(key).strip(): str(value).strip()
        for key, value in options.items()
        if str(key).strip() and str(value).strip()
    }


def slugify(text: Any) -> str:
    value = re.sub(r"[^a-z0-9]+", "-", normalise_text(text))
    return value.strip("-")
