"""Save a 20-row, git-safe sample of the manual run dataset.

The full 44-row dataset lives outside git at
``E:\\product-intel-phase0-raw\\cosmetics.lk\\manual_run_fbqmBoRucwO0eg1DQ\\all_fields.json``.
Only a sample is committed, so the report's claims are checkable from a clone without
carrying a large file or anything personal.

Run:
    python scripts/save_manual_sample.py
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
RAW = Path(
    r"E:\product-intel-phase0-raw\cosmetics.lk"
    r"\manual_run_fbqmBoRucwO0eg1DQ\all_fields.json"
)
SAMPLES = AUDIT_ROOT / "samples"
SAMPLE_SIZE = 20


def main() -> int:
    rows = json.loads(RAW.read_text(encoding="utf-8"))
    grouping = json.loads(
        (AUDIT_ROOT / "data" / "grouping_experiment.json").read_text(encoding="utf-8")
    )

    sample = {
        "source": "manual apify/e-commerce-scraping-tool run, cosmetics.lk",
        "run_id": "fbqmBoRucwO0eg1DQ",
        "full_dataset_rows": len(rows),
        "full_dataset_location": "E:\\product-intel-phase0-raw\\ (outside git)",
        "sampled_at": datetime.now(timezone.utc).isoformat(),
        "note": (
            "First 20 of 44 rows, unmodified. The run was executed by hand in the Apify "
            "console, not by any script in this audit."
        ),
        "claims_rechecked": grouping["claims_rechecked"],
        "cost": grouping["cost"],
        "items": rows[:SAMPLE_SIZE],
    }

    SAMPLES.mkdir(parents=True, exist_ok=True)
    destination = SAMPLES / "manual_run_fbqmBoRucwO0eg1DQ_sample.json"
    destination.write_text(json.dumps(sample, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"rows in dataset : {len(rows)}")
    print(f"rows in sample  : {len(sample['items'])}")
    print(f"wrote {destination} ({destination.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
