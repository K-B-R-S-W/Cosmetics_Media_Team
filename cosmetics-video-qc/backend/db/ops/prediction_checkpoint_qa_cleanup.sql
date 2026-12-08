-- ============================================================================
-- OPS SQL (NOT a migration): Prediction Checkpoint QA Preview & Cleanup
-- ============================================================================
-- Rules:
--   1. ALWAYS run Section 1 (Preview) first and verify every listed row is a QA
--      test row (is_test = true, job_id IS NULL, video_id IS NULL, matching batch).
--   2. NEVER delete by URL or name. Section 2 requires BOTH an explicit UUID[]
--      run id list AND the exact test_batch_id, and ABORTS if any listed row is
--      not a test row or belongs to another batch.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Section 1: PREVIEW (read-only) — replace the placeholders before running
-- ----------------------------------------------------------------------------
/*
WITH target AS (
    SELECT
        '00000000-0000-0000-0000-000000000000'::uuid AS batch_id,
        ARRAY[
            '00000000-0000-0000-0000-000000000001'::uuid,
            '00000000-0000-0000-0000-000000000002'::uuid
        ] AS run_ids
)
SELECT
    r.id AS prediction_run_id,
    r.is_test,
    r.test_batch_id,
    r.job_id,
    r.video_id,
    r.platform,
    r.link_generation,
    (SELECT COUNT(*) FROM public.prediction_checkpoint_jobs j WHERE j.prediction_run_id = r.id) AS jobs_count,
    (SELECT COUNT(*) FROM public.prediction_actuals a WHERE a.prediction_run_id = r.id) AS actuals_count
FROM public.prediction_runs r
CROSS JOIN target t
WHERE r.id = ANY(t.run_ids);
*/

-- ----------------------------------------------------------------------------
-- Section 2: GUARDED CLEANUP — aborts if ANY listed row is not a matching test row
-- ----------------------------------------------------------------------------
/*
DO $$
DECLARE
    v_batch_id UUID := '00000000-0000-0000-0000-000000000000'::uuid;
    v_run_ids  UUID[] := ARRAY[
        '00000000-0000-0000-0000-000000000001'::uuid,
        '00000000-0000-0000-0000-000000000002'::uuid
    ];
    v_total_found INTEGER;
    v_unsafe_count INTEGER;
    v_deleted_actuals INTEGER;
    v_deleted_jobs INTEGER;
    v_deleted_runs INTEGER;
BEGIN
    IF array_length(v_run_ids, 1) IS NULL THEN
        RAISE EXCEPTION 'Refusing cleanup: explicit run_ids array must not be empty';
    END IF;

    SELECT COUNT(*)
    INTO v_total_found
    FROM public.prediction_runs
    WHERE id = ANY(v_run_ids);

    IF v_total_found <> array_length(v_run_ids, 1) THEN
        RAISE EXCEPTION 'Refusing cleanup: expected % rows, found %', array_length(v_run_ids, 1), v_total_found;
    END IF;

    SELECT COUNT(*)
    INTO v_unsafe_count
    FROM public.prediction_runs
    WHERE id = ANY(v_run_ids)
      AND (
          is_test IS DISTINCT FROM true
          OR test_batch_id IS DISTINCT FROM v_batch_id
          OR job_id IS NOT NULL
          OR video_id IS NOT NULL
      );

    IF v_unsafe_count > 0 THEN
        RAISE EXCEPTION 'ABORTING cleanup: % listed row(s) are NOT isolated QA test rows for batch %', v_unsafe_count, v_batch_id;
    END IF;

    DELETE FROM public.prediction_actuals
    WHERE prediction_run_id = ANY(v_run_ids);
    GET DIAGNOSTICS v_deleted_actuals = ROW_COUNT;

    DELETE FROM public.prediction_checkpoint_jobs
    WHERE prediction_run_id = ANY(v_run_ids);
    GET DIAGNOSTICS v_deleted_jobs = ROW_COUNT;

    DELETE FROM public.prediction_runs
    WHERE id = ANY(v_run_ids)
      AND is_test = true
      AND test_batch_id = v_batch_id;
    GET DIAGNOSTICS v_deleted_runs = ROW_COUNT;

    RAISE NOTICE 'QA cleanup complete for batch %: deleted % actual(s), % job(s), % run(s).',
        v_batch_id, v_deleted_actuals, v_deleted_jobs, v_deleted_runs;
END;
$$;
*/
