import json
import sys
from pathlib import Path

sys.path.insert(0, "backend")
from dotenv import load_dotenv

load_dotenv("backend/.env")

from product_intel.normalise import (  # noqa: E402
    product_type_set,
    product_type_sets_conflict,
)

gaps = json.loads(
    Path("E:/kilo-tmp/checkpoint11b/step0_analysis.json").read_text(encoding="utf-8")
)["015_largest_gaps"]

rows = []
for row in gaps:
    ours = row.get("ours_title") or ""
    theirs = row.get("theirs_title") or ""
    conflict = product_type_sets_conflict(ours, theirs)
    rows.append(
        {
            "pct": row["pct"],
            "store": row["store"],
            "ours": ours,
            "theirs": theirs,
            "ours_types": sorted(product_type_set(ours)),
            "theirs_types": sorted(product_type_set(theirs)),
            "bundle_conflict": conflict,
            "barcode_equal": bool(row.get("ours_gtin") and row.get("theirs_gtin") and row["ours_gtin"] == row["theirs_gtin"]),
            "size_agrees": row.get("size_agrees"),
            "rule": row.get("rule"),
        }
    )

bundle_rows = [r for r in rows if r["bundle_conflict"]]
print(json.dumps({"gaps": len(rows), "bundle_mismatches": len(bundle_rows)}, indent=2))
for r in bundle_rows:
    print(json.dumps(r, ensure_ascii=False, indent=2))

Path("E:/kilo-tmp/checkpoint11b2/0b6_gaps_with_bundle.json").write_text(
    json.dumps({"rows": rows, "bundle_mismatch_count": len(bundle_rows)}, indent=2, ensure_ascii=False),
    encoding="utf-8",
)
