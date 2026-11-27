from __future__ import annotations

from product_intel.normalise import (
    UNKNOWN_BRAND_KEY,
    brand_display,
    brand_key,
)
from product_intel.priority_brands import (
    DEFAULT_PRIORITY_BRANDS,
    PRIORITY_BRANDS,
    label_for,
)


def test_every_priority_brand_is_in_the_default_list():
    assert len(DEFAULT_PRIORITY_BRANDS) == 31
    keys = [key for key, _label in PRIORITY_BRANDS]
    assert list(DEFAULT_PRIORITY_BRANDS) == keys
    assert len(set(keys)) == len(keys)


def test_the_31_priority_brands_resolve_from_the_real_store_spellings():
    """The raw spellings below were read from the live offers and own variants."""
    cases = {
        "Anua": "anua",
        "anua": "anua",
        "ANUA": "anua",
        "Arencia": "arencia",
        "Aveeno": "aveeno",
        "AXIS-Y": "axisy",
        "Axis-y": "axisy",
        "Axis-Y": "axisy",
        "Cantu": "cantu",
        "SKIN1004": "skin1004",
        "SKIN 1004": "skin1004",
        "centella": "centella",
        "Centella": "centella",
        "Centellian24": "centellian24",
        "centellian": "centellian24",
        "CeraVe": "cerave",
        "cerave": "cerave",
        "Cerave": "cerave",
        "Cetaphil": "cetaphil",
        "COSRX": "cosrx",
        "cosrx": "cosrx",
        "Dr.Althea": "dralthea",
        "dr althea": "dralthea",
        "Garnier": "garnier",
        "GARNIER": "garnier",
        "glutawhite": "glutawhite",
        "Jovees": "jovees",
        "Keune": "keune",
        "K-SECRET": "ksecret",
        "K Secret": "ksecret",
        "KSECRET": "ksecret",
        "La Roche-Posay": "larocheposay",
        "LA ROCHE POSAY": "larocheposay",
        "larocheposay": "larocheposay",
        "L'Oreal": "loreal",
        "Loreal": "loreal",
        "loreal": "loreal",
        "Medicube": "medicube",
        "Mielle": "mielle",
        "Neutrogena": "neutrogena",
        "Nivea": "nivea",
        "OGX": "ogx",
        "Olay": "olay",
        "Olifair": "olifair",
        "Palmer's": "palmers",
        "PALMERS": "palmers",
        "savol": "savol",
        "St. Ives": "stives",
        "ST. IVES": "stives",
        "The Ordinary": "theordinary",
        "ordinary": "theordinary",
        "TRESemme": "tresemme",
        "tresemme": "tresemme",
        "Vaseline": "vaseline",
    }
    for raw, expected in cases.items():
        assert brand_key(raw) == expected, raw
        if expected != "skin1004":
            assert expected in DEFAULT_PRIORITY_BRANDS, expected


def test_skin1004_is_not_folded_into_centella():
    """SKIN1004 is its own brand, not a spelling of Centella."""
    assert brand_key("SKIN1004") == "skin1004"
    assert brand_key("SKIN 1004") == "skin1004"
    assert brand_key("centella") == "centella"
    assert "skin1004" not in DEFAULT_PRIORITY_BRANDS


def test_a_quantity_is_never_a_brand():
    for raw in ("12pcs", "1pc", "1 pc", "13pcs", "100ml", "50 g", "2 x 30ml", "24 patches"):
        assert brand_key(raw) == "", raw


def test_a_store_name_or_domain_is_never_a_brand():
    for raw in (
        "LibertyStore.lk",
        "libertystore-lk",
        "Natural Cosmetics LK",
        "cosmetics.lk",
        "Angels Beauty",
        "luxessebeauty",
        "Run Rabbit",
        "Glow Skin",
        "Essentials.lk",
        "janet.lk",
        "watsans.lk",
    ):
        assert brand_key(raw) == "", raw


def test_a_brand_store_keeps_its_own_label_as_a_brand():
    """Spa Ceylon sells its own label, so that label is a real brand."""
    assert brand_key("Spa Ceylon Sri Lanka") == "spaceylon"
    assert brand_key("spaceylonlk") == "spaceylon"


def test_a_single_generic_word_is_never_a_brand():
    for raw in ("beauty", "cosmetic", "gift", "best", "serum", "shampoo", "skincare"):
        assert brand_key(raw) == "", raw


def test_unbranded_maps_to_the_shared_unknown_key_and_label():
    assert UNKNOWN_BRAND_KEY == "unbrandedunknown"
    assert brand_display("") == "Unbranded/Unknown"
    assert brand_display("cerave") == "Cerave"


def test_priority_labels_are_friendly_not_internal_keys():
    assert label_for("larocheposay") == "La Roche-Posay"
    assert label_for("stives") == "St. Ives"
    assert label_for("theordinary") == "The Ordinary"
    assert label_for("unbrandedunknown") == "Unbrandedunknown"
