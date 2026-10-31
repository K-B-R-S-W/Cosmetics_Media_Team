"""
export/export_csv.py

Exports a flat findings list as CSV — matches the format the media team
already works in (their existing Excel-based workflow).

Columns: agent, severity, title, description, timestamp_start_sec,
         timestamp_end_sec, video_id, filename, analyzed_at
"""

import csv
import os


def export_csv(report: dict, out_path: str) -> str:
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)

    fieldnames = [
        "agent",
        "severity",
        "title",
        "description",
        "timestamp_start_sec",
        "timestamp_end_sec",
        "video_id",
        "filename",
        "analyzed_at",
    ]

    with open(out_path, "w", newline="", encoding="utf-8-sig") as f:
        # utf-8-sig so Excel on Windows opens it without BOM issues
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()

        for finding in report.get("findings", []):
            writer.writerow({
                "agent":               finding.get("agent", ""),
                "severity":            finding.get("severity", ""),
                "title":               finding.get("title", ""),
                "description":         finding.get("description", ""),
                "timestamp_start_sec": finding.get("timestamp_start_sec", ""),
                "timestamp_end_sec":   finding.get("timestamp_end_sec", ""),
                "video_id":            report.get("video_id", ""),
                "filename":            report.get("filename", ""),
                "analyzed_at":         report.get("analyzed_at", ""),
            })

    return out_path
