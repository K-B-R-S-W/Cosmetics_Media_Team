"""D13 pre-check: confirm each match id still carries the title the owner listed."""

from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(BACKEND / ".env")

from product_intel import repository as repo  # noqa: E402
from product_intel.matching import size_text  # noqa: E402

EXPECTED = {
    "687e8a24-ccad-4976-b60f-858832ade9b2": "Cantu Argan Oil Leave-In Conditioning Cream",
    "a16da31b-aa18-4f33-a19e-724f477a7d52": "Cetaphil Baby Wash & Shampoo",
    "63875372-7933-45eb-bc3b-316802d66c95": "Loreal Collagen Moisture Filler",
    "967e8701-0fe7-47c9-8036-a6dee9b326f1": "Vitamin C Serum",
    "150d05cb-5fd9-48d9-9c8c-4ce45ad0d406": "Total Repair 5 Conditioner",
    "d74b4b7a-6b97-44c6-b615-0b89b5fe0c64": "Nivea Q10 Vitamin C Body Lotion",
    "f8ee9d3f-ca68-40ce-90f6-f2a806ba132f": "Vitamin C Serum",
}


def main() -> int:
    matches = {str(row.get("id")): row for row in repo.select_all(repo.MATCHES)}
    variants = {str(row.get("id")): row for row in repo.select_all(repo.OWN_VARIANTS)}
    offers = {str(row.get("id")): row for row in repo.select_all(repo.OFFERS)}
    out = []
    for match_id, expected in EXPECTED.items():
        match = matches.get(match_id)
        if not match:
            out.append({"id": match_id, "status": "MISSING", "expected": expected})
            continue
        ours = variants.get(str(match.get("own_variant_id"))) or {}
        theirs = offers.get(str(match.get("offer_id"))) or {}
        title = str(ours.get("title") or "")
        tokens = [word.lower() for word in expected.split() if word.lower() not in ("&",)]
        hit = sum(1 for token in tokens if token in title.lower())
        out.append(
            {
                "id": match_id,
                "status": "ok" if hit >= max(2, len(tokens) // 2) else "MISMATCH",
                "state": match.get("state"),
                "detail": match.get("decision_detail"),
                "our_title": title,
                "our_size": size_text(ours),
                "their_title": theirs.get("title"),
                "their_size": size_text(theirs),
                "expected": expected,
                "token_hits": f"{hit}/{len(tokens)}",
            }
        )
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
