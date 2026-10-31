import argparse
import sys
from db.client import get_db
from db.seed import seed_competitors

REQUIRED_TABLES = [
    "videos",
    "analysis_jobs",
    "analysis_stages",
    "reports",
    "findings",
    "competitors",
    "competitor_posts",
    "own_posts",
    "platforms",
]

def init_db() -> bool:
    db = get_db()
    for table_name in REQUIRED_TABLES:
        try:
            db.table(table_name).select("id").limit(1).execute()
        except Exception as e:
            sys.stderr.write(f"Error checking table '{table_name}': {e}\n")
            return False

    seed_competitors()
    return True

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Verify and initialise Supabase tables.")
    args = parser.parse_args()

    success = init_db()
    if success:
        print("[OK] Supabase connection and tables verified.")
    else:
        sys.exit(1)
