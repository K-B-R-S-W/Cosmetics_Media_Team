"""
export/export_json.py

Writes the full report dict as pretty-printed JSON.
The dict matches design/03_report_json_structure.md exactly.
"""

import json
import os


def export_json(report: dict, out_path: str) -> str:
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    return out_path
