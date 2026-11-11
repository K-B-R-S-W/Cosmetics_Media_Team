"""
db/backfill_product_category.py — One-off backfill script for product_category
Master Spec v1 (§15) & Phase 10 Decision §2.2

Re-classifies existing own_posts and competitor_posts rows by analyzing their stored
captions via classify_post_caption_full() to populate product_category.
"""

import argparse
import time
from agents.competitor_classifier import classify_post_caption_full
from db.client import get_db


def backfill_table(table_name: str, batch_size: int = 50, dry_run: bool = False) -> int:
    db = get_db()
    print(f"[*] Scanning {table_name} for posts without product_category...")

    try:
        res = db.table(table_name).select("id, caption, content_type, product_category").execute()
        rows = res.data or []
    except Exception as e:
        print(f"[-] Failed to fetch rows from {table_name}: {e}")
        return 0

    to_update = [r for r in rows if not r.get("product_category")]
    print(f"[*] Found {len(to_update)} / {len(rows)} posts in {table_name} requiring product_category backfill.")

    if dry_run or not to_update:
        return len(to_update)

    updated_count = 0
    for idx, row in enumerate(to_update):
        post_id = row["id"]
        caption = row.get("caption") or ""
        cls_res = classify_post_caption_full(caption)
        if cls_res is None:
            # P21: a failed API call must not be stored as "other"; leave the row as is.
            continue
        new_cat = cls_res.get("product_category", "general")
        new_type = cls_res.get("content_type", row.get("content_type") or "other")

        update_payload = {"product_category": new_cat}
        if not row.get("content_type"):
            update_payload["content_type"] = new_type

        try:
            db.table(table_name).update(update_payload).eq("id", post_id).execute()
            updated_count += 1
            if (idx + 1) % 10 == 0 or (idx + 1) == len(to_update):
                print(f"    Processed {idx + 1}/{len(to_update)} in {table_name}...")
        except Exception as e:
            print(f"[-] Error updating {table_name} post {post_id}: {e}")

        time.sleep(0.1)

    print(f"[+] Successfully backfilled {updated_count} posts in {table_name}.")
    return updated_count


def main():
    parser = argparse.ArgumentParser(description="Backfill product_category for existing posts.")
    parser.add_argument("--dry-run", action="store_true", help="Scan and report without writing to Supabase")
    parser.add_argument("--batch-size", type=int, default=50, help="Batch size for updates")
    args = parser.parse_args()

    print("[*] Starting product_category backfill job...")
    own_count = backfill_table("own_posts", batch_size=args.batch_size, dry_run=args.dry_run)
    comp_count = backfill_table("competitor_posts", batch_size=args.batch_size, dry_run=args.dry_run)
    print(f"[OK] Backfill complete. Total posts processed: {own_count + comp_count}")


if __name__ == "__main__":
    main()
