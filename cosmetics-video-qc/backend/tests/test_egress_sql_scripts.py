"""Static checks on the Step 5 database scripts.

These scripts are for the owner to run by hand, so nothing here executes them.
What is checked is the promise made around them:

  * they contain no destructive statement the task forbade;
  * the slim script deletes no row and re-points the foreign key, which is the
    one subtle part of a rename-based swap;
  * the read-only view file creates no table and no column.

A mistake in any of those would be found at 2 a.m. by the person running the
script, which is exactly the wrong time.
"""

from __future__ import annotations

import re
from pathlib import Path

DB = Path(__file__).resolve().parents[1] / "db"


def sql(name: str) -> str:
    path = DB / name
    assert path.exists(), f"missing script {name}"
    return path.read_text(encoding="utf-8")


def statements(text: str) -> str:
    """The script with its comments removed, so a comment can never satisfy a check."""
    without_block = re.sub(r"/\*[\s\S]*?\*/", " ", text)
    return re.sub(r"--[^\n]*", " ", without_block)


# --------------------------------------------------------------- vacuum full ---


def test_the_vacuum_script_is_a_vacuum_and_nothing_else():
    body = statements(sql("product_intel_vacuum_full.sql"))
    assert re.search(r"VACUUM\s*\(\s*FULL", body, re.IGNORECASE)
    # It may ANALYZE, and it may SELECT to measure. It may not change data.
    forbidden = ("DELETE FROM", "TRUNCATE", "UPDATE ", "INSERT INTO", "DROP TABLE")
    for statement in forbidden:
        assert statement.lower() not in body.lower(), f"vacuum script must not contain {statement}"


def test_the_vacuum_script_warns_about_peak_disk():
    """The 500 MB limit makes a naive VACUUM FULL fail; the warning must be there."""
    text = sql("product_intel_vacuum_full.sql").lower()
    assert "peak disk" in text
    assert "no space left" in text
    assert "214" in text


def test_the_vacuum_script_verifies_the_row_count_is_unchanged():
    body = statements(sql("product_intel_vacuum_full.sql"))
    assert "rows_before" in body and "rows_after" in body
    assert "rows_after MUST equal rows_before" in sql("product_intel_vacuum_full.sql")


# --------------------------------------------------------------- slim swap -----


def test_the_slim_script_deletes_no_row():
    body = statements(sql("product_intel_slim_matches.sql"))
    assert "DELETE FROM" not in body.upper()
    assert "TRUNCATE" not in body.upper()


def test_the_slim_script_drops_the_old_table_only_commented_out():
    """The irreversible step must require a human to uncomment it."""
    text = sql("product_intel_slim_matches.sql")
    live = [line for line in text.splitlines() if "DROP TABLE" in line.upper()]
    assert live, "the cleanup statement must be documented"
    for line in live:
        assert line.lstrip().startswith("--"), "the DROP must stay commented out"


def test_the_slim_script_re_points_the_audit_foreign_key():
    """The whole rename-based swap hinges on this; renaming does NOT move the FK."""
    body = statements(sql("product_intel_slim_matches.sql"))
    assert re.search(
        r"DROP\s+CONSTRAINT\s+product_intel_review_decisions_match_id_fkey",
        body,
        re.IGNORECASE,
    ), "the audit FK must be dropped and re-created, not assumed to follow the rename"
    assert re.search(
        r"ADD\s+CONSTRAINT\s+product_intel_review_decisions_match_id_fkey[\s\S]*?"
        r"REFERENCES\s+public\.product_intel_matches\s*\(\s*id\s*\)\s*ON\s+DELETE\s+CASCADE",
        body,
        re.IGNORECASE,
    )


def test_the_swap_and_the_fk_re_point_are_in_one_transaction():
    body = statements(sql("product_intel_slim_matches.sql"))
    # Find the transaction that contains the first rename.
    begin = body.upper().find("BEGIN;")
    assert begin != -1, "the swap must open a transaction"
    commit = body.upper().find("COMMIT;", begin)
    assert commit != -1, "the swap must close its transaction"
    block = body[begin:commit]
    assert "RENAME TO product_intel_matches_old" in block
    assert "product_intel_review_decisions_match_id_fkey" in block


def test_the_slim_script_rebuilds_every_index_the_live_table_has():
    """A CREATE TABLE AS carries no indexes; a missing one would silently vanish."""
    body = statements(sql("product_intel_slim_matches.sql"))
    # The indexes the migrations create on this table (036, 038, 041, 044, 045).
    required = {
        "queue_idx": r"\(state, confidence, created_at\)",
        "own_idx": r"\(own_variant_id, state\)",
        "store_idx": r"\(store_id, state\)",
        "detail_idx": r"\(decision_detail, store_id\)",
        "system_rule_idx": r"\(system_rule, store_id\)",
        "store_id_idx": r"\(store_id, id\)",
        "updated_idx": r"\(updated_at DESC\)",
    }
    missing = [
        name
        for name, pattern in required.items()
        if not re.search(r"CREATE\s+INDEX[\s\S]{0,200}?" + pattern, body, re.IGNORECASE)
    ]
    assert not missing, f"the slim table is missing indexes: {missing}"


def test_the_slim_script_keeps_evidence_for_rows_the_ui_still_reads():
    """Only `rejected` may be compacted. Accepted and pending still need it."""
    body = statements(sql("product_intel_slim_matches.sql"))
    assert re.search(r"WHEN\s+state\s*=\s*'rejected'\s+THEN\s+'\{\}'", body, re.IGNORECASE), (
        "the compaction must be scoped to rejected rows"
    )
    # And the verification must assert the opposite case is empty.
    text = sql("product_intel_slim_matches.sql")
    assert "live_rows_without_evidence" in text
    assert "MUST be 0" in text


def test_the_slim_script_backfills_the_score_the_rules_need():
    body = statements(sql("product_intel_slim_matches.sql"))
    assert re.search(r"name_score\s+DOUBLE\s+PRECISION", body, re.IGNORECASE)
    assert re.search(r"evidence\s*->\s*'name'\s*->>\s*'score'", body, re.IGNORECASE), (
        "the backfill must lift evidence.name.score, which is what auto_rules reads"
    )


def test_both_scripts_export_before_they_change_anything():
    for name in ("product_intel_vacuum_full.sql", "product_intel_slim_matches.sql"):
        text = sql(name).lower()
        assert "pg_dump" in text, f"{name} must document the export"
        assert "rollback" in text, f"{name} must document the rollback"
        # The export must be described before the first mutating statement.
        first_alter = text.find("alter table")
        first_vacuum = text.find("vacuum (full")
        first_write = min(index for index in (first_alter, first_vacuum) if index != -1)
        assert text.find("pg_dump") < first_write, f"{name} must export before it writes"


# ---------------------------------------------- slim script: names and order ---

# The authoritative names from migrations 036/038/041/044/045, plus the
# live-list index this script adds.
ORIGINAL_CONSTRAINTS = [
    "product_intel_matches_pkey",
    "product_intel_matches_own_variant_id_store_id_offer_id_key",
    "product_intel_matches_confidence_check",
    "product_intel_matches_state_check",
    "product_intel_matches_reason_check",
    "product_intel_matches_own_variant_id_fkey",
    "product_intel_matches_store_id_fkey",
    "product_intel_matches_offer_id_fkey",
    "product_intel_matches_first_seen_scan_id_fkey",
    "product_intel_matches_last_seen_scan_id_fkey",
]
ORIGINAL_INDEXES = [
    "product_intel_matches_queue_idx",
    "product_intel_matches_own_idx",
    "product_intel_matches_store_idx",
    "product_intel_matches_detail_idx",
    "product_intel_matches_system_rule_idx",
    "product_intel_matches_store_id_idx",
    "product_intel_matches_updated_idx",
    "product_intel_matches_live_list_idx",
]


def test_the_slim_script_restores_every_original_constraint_name():
    body = statements(sql("product_intel_slim_matches.sql"))
    missing = [
        name
        for name in ORIGINAL_CONSTRAINTS
        if not re.search(r"RENAME\s+CONSTRAINT\s+\S+\s*\n?\s*TO\s+" + name + r"\b", body, re.I)
    ]
    assert not missing, f"the rename block never restores: {missing}"


def test_the_slim_script_restores_every_original_index_name():
    body = statements(sql("product_intel_slim_matches.sql"))
    missing = [
        name
        for name in ORIGINAL_INDEXES
        if not re.search(r"RENAME\s+TO\s+" + name + r"\b", body, re.I)
    ]
    assert not missing, f"the rename block never restores: {missing}"


def test_the_slim_script_frees_the_original_names_from_the_old_table_first():
    """Index names are unique per SCHEMA, so the old table must give them up."""
    body = statements(sql("product_intel_slim_matches.sql"))
    # The old table renames must come BEFORE the new table takes the names back.
    old_free = body.find("RENAME CONSTRAINT product_intel_matches_pkey TO product_intel_matches_old_pkey")
    new_take = body.find("RENAME CONSTRAINT product_intel_matches_new_pkey TO product_intel_matches_pkey")
    assert old_free != -1, "the old table must release the original primary key name"
    assert new_take != -1, "the new table must take the original primary key name"
    assert old_free < new_take, "the old table must release the names first"

    old_idx = body.find("RENAME TO product_intel_matches_old_queue_idx")
    new_idx = body.find("RENAME TO product_intel_matches_queue_idx")
    assert old_idx != -1 and new_idx != -1 and old_idx < new_idx


def test_the_slim_script_fails_loudly_when_a_name_is_missing():
    text = sql("product_intel_slim_matches.sql")
    assert "RAISE EXCEPTION" in text, "the name check must raise, not just print"
    assert "object names not restored" in text


def test_the_slim_script_drops_the_view_before_the_swap_and_says_to_recreate_it():
    """A view binds to a table OID, so it must go before the rename."""
    body = statements(sql("product_intel_slim_matches.sql"))
    drop = body.find("DROP VIEW IF EXISTS public.product_intel_matches_live")
    rename = body.find("RENAME TO product_intel_matches_old")
    assert drop != -1, "the script must drop the egress view"
    assert rename != -1
    assert drop < rename, "the view must be dropped BEFORE the swap"

    text = sql("product_intel_slim_matches.sql")
    # And the reader must be told to re-create it.
    assert "product_intel_egress_views.sql" in text
    assert "REQUIRED AFTER THE SWAP" in text.upper()


def test_the_slim_script_says_the_functions_are_late_bound():
    text = sql("product_intel_slim_matches.sql").lower()
    assert "late binding" in text or "late-bound" in text
    # And that they therefore need no action.
    assert "functions" in text


def test_the_slim_script_requires_the_guard_to_be_deployed_first():
    text = sql("product_intel_slim_matches.sql").lower()
    assert "after" in text and "guard" in text
    assert "re-inflate" in text or "re-inflates" in text


def test_the_slim_script_states_the_peak_disk_arithmetic_plainly():
    text = sql("product_intel_slim_matches.sql")
    # The numbers we actually have, not a vague warning.
    assert "101 MB" in text, "the headroom figure must be stated"
    assert "500 MB" in text, "the plan limit must be stated"
    assert "not banked until" in text.lower(), "the saving timing must be explicit"
    assert "old + new" in text.lower() or "OLD + NEW" in text, (
        "the peak must say old and new coexist"
    )


def test_the_slim_script_documents_that_nothing_reads_name_score():
    text = sql("product_intel_slim_matches.sql")
    assert "name_score" in text
    # The safety claim must be stated, with the files checked.
    lowered = text.lower()
    assert "no application code reads" in lowered
    for name in ("matching.py", "matching_service.py", "review.py"):
        assert name in text, f"the safety check must name {name}"


def test_the_slim_script_says_one_batch_first_before_looping():
    text = sql("product_intel_slim_matches.sql")
    lowered = text.lower()
    assert "one batch first" in lowered or "run this one batch" in lowered
    # And gives a way to measure it.
    assert "pg_total_relation_size" in text
    assert "n_dead_tup" in text


# ----------------------------------------------------------- read-only views ---


def test_the_view_file_creates_nothing_and_alters_nothing():
    body = statements(sql("product_intel_egress_views.sql")).upper()
    for forbidden in (
        "CREATE TABLE",
        "ALTER TABLE",
        "DELETE FROM",
        "TRUNCATE",
        "INSERT INTO",
        "UPDATE ",
        "DROP TABLE",
    ):
        assert forbidden not in body, f"the view file must not contain {forbidden}"


def test_the_view_file_objects_are_read_only_and_invoker_rights():
    # Count DEFINITIONS, not prose: the header legitimately mentions these words.
    body = statements(sql("product_intel_egress_views.sql"))
    # Two functions, both STABLE + SECURITY INVOKER: a read-only answer that
    # still honours the caller's RLS.
    assert body.count("LANGUAGE sql") == 2
    assert body.count("SECURITY INVOKER") == 2
    # The VIEW uses the option form, which keeps RLS in force for the caller.
    assert re.search(r"WITH\s*\(\s*security_invoker\s*=\s*true\s*\)", body, re.IGNORECASE)
    # A volatile or definer-rights function would be a privilege escalation.
    assert "SECURITY DEFINER" not in body.upper()
    assert "VOLATILE" not in body.upper()


def test_the_live_view_matches_the_loader_state_filter():
    """The view must select the same states `LIST_MATCH_STATES` names."""
    text = sql("product_intel_egress_views.sql")
    assert re.search(
        r"WHERE\s+state\s+IN\s*\(\s*'accepted'\s*,\s*'pending'\s*\)",
        text,
        re.IGNORECASE,
    )


def test_the_brand_presence_view_matches_the_matrix_cell_predicates():
    """It must not filter removed_at, which the matrix does not filter either."""
    text = sql("product_intel_egress_views.sql")
    # Isolate the brand presence function body.
    start = text.find("CREATE OR REPLACE FUNCTION public.product_intel_brand_presence")
    assert start != -1
    body = statements(text[start:])
    body = body[: body.find("$$;")]
    assert "removed_at" not in body, (
        "buildBrandMatrix counts every stored offer; filtering removed_at here "
        "would make the view disagree with the rendered table"
    )
    assert "stock_state = 'in_stock'" in body
    assert "effective_price_lkr > 0" in body


def test_the_verified_offer_view_matches_tracked_url_counts():
    text = sql("product_intel_egress_views.sql")
    start = text.find("CREATE OR REPLACE FUNCTION public.product_intel_verified_offer_counts")
    body = statements(text[start:])
    body = body[: body.find("$$;")]
    assert "count(DISTINCT m.offer_id)" in body
    assert "m.state = 'accepted'" in body
    assert "IN ('barcode_verified', 'confirmed')" in body


# ------------------------------------------------- view file: run order ---


def test_the_view_file_states_the_run_order_relative_to_the_slim_swap():
    text = sql("product_intel_egress_views.sql")
    lowered = text.lower()
    assert "run order" in lowered
    assert "product_intel_slim_matches.sql" in text
    # The two cases: after the swap, or any time if it is never run.
    assert "after that swap" in lowered
    assert "any time" in lowered


def test_the_view_file_says_the_functions_are_late_bound_and_only_the_view_is_not():
    text = sql("product_intel_egress_views.sql")
    lowered = text.lower()
    assert "late binding" in lowered
    # It must distinguish the functions (fine) from the view (must be recreated).
    assert "functions need no re-create" in lowered
    assert "only the view" in lowered or "view needs the drop/recreate" in lowered


def test_the_view_file_has_a_rollback_block():
    text = sql("product_intel_egress_views.sql")
    assert "-- ROLLBACK" in text
    assert "DROP VIEW" in text
    assert "DROP FUNCTION public.product_intel_verified_offer_counts()" in text
    assert "DROP FUNCTION public.product_intel_brand_presence()" in text


def test_the_view_file_is_entirely_create_or_replace():
    """A re-run must update in place, never fail on an existing object."""
    body = statements(sql("product_intel_egress_views.sql"))
    creates = re.findall(r"CREATE\s+(?:OR\s+REPLACE\s+)?(VIEW|FUNCTION)", body, re.IGNORECASE)
    replaces = re.findall(r"CREATE\s+OR\s+REPLACE\s+(?:VIEW|FUNCTION)", body, re.IGNORECASE)
    assert len(creates) == len(replaces) == 3, (creates, replaces)

