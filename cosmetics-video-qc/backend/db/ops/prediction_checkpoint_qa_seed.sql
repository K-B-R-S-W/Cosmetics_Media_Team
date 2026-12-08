-- ============================================================================
-- OPS SQL (NOT a migration): Prediction Checkpoint QA Seed (is_test = true)
-- ============================================================================
-- Inserts isolated QA prediction_runs (is_test = true, one test_batch_id,
-- job_id = NULL, video_id = NULL) unlinked, then links each via
-- link_prediction_post so triggers and checkpoint jobs follow the exact
-- production path.
--
-- Record the returned test_batch_id and run_ids for prediction_checkpoint_qa_cleanup.sql.
-- ============================================================================

WITH params AS (
    SELECT
        gen_random_uuid() AS batch_id,
        NOW() - INTERVAL '25 hours' AS pub_24h_due
),
inserted AS (
    INSERT INTO public.prediction_runs (
        video_id,
        job_id,
        platform,
        run_type,
        p25_views,
        p50_views,
        p75_views,
        confidence_score,
        is_test,
        test_batch_id
    )
    SELECT
        NULL,
        NULL,
        v.platform,
        'automated_post_qc',
        8000,
        10000,
        12000,
        0.850,
        true,
        p.batch_id
    FROM params p
    CROSS JOIN (
        VALUES
            ('instagram', 'https://www.instagram.com/reel/QA-STUB-OK-001/'),
            ('tiktok',    'https://www.tiktok.com/@cosmeticslk/video/9999999999999990001')
    ) AS v(platform, stub_url)
    RETURNING id, platform, is_test, test_batch_id
),
paired AS (
    SELECT
        i.id AS run_id,
        i.platform,
        i.test_batch_id,
        p.pub_24h_due,
        CASE i.platform
            WHEN 'instagram' THEN 'https://www.instagram.com/reel/QA-STUB-OK-001/'
            ELSE 'https://www.tiktok.com/@cosmeticslk/video/9999999999999990001'
        END AS post_url,
        jsonb_build_array(
            jsonb_build_object(
                'checkpoint', '24h',
                'due_at',        p.pub_24h_due + INTERVAL '24 hours',
                'grace_ends_at', p.pub_24h_due + INTERVAL '30 hours',
                'late_ends_at',  p.pub_24h_due + INTERVAL '48 hours',
                'status', 'pending'
            ),
            jsonb_build_object(
                'checkpoint', '72h',
                'due_at',        p.pub_24h_due + INTERVAL '72 hours',
                'grace_ends_at', p.pub_24h_due + INTERVAL '84 hours',
                'late_ends_at',  p.pub_24h_due + INTERVAL '144 hours',
                'status', 'pending'
            ),
            jsonb_build_object(
                'checkpoint', '7d',
                'due_at',        p.pub_24h_due + INTERVAL '168 hours',
                'grace_ends_at', p.pub_24h_due + INTERVAL '192 hours',
                'late_ends_at',  p.pub_24h_due + INTERVAL '336 hours',
                'status', 'pending'
            ),
            jsonb_build_object(
                'checkpoint', '30d',
                'due_at',        p.pub_24h_due + INTERVAL '720 hours',
                'grace_ends_at', p.pub_24h_due + INTERVAL '768 hours',
                'late_ends_at',  p.pub_24h_due + INTERVAL '1080 hours',
                'status', 'pending'
            )
        ) AS job_specs
    FROM inserted i
    CROSS JOIN params p
)
SELECT
    paired.test_batch_id,
    linked.outcome,
    linked.prediction_run_id,
    paired.platform,
    linked.link_generation,
    linked.jobs_created
FROM paired
CROSS JOIN LATERAL public.link_prediction_post(
    p_prediction_run_id => paired.run_id,
    p_published_post_url => paired.post_url,
    p_published_platform_post_id => NULL,
    p_published_at => paired.pub_24h_due,
    p_jobs => paired.job_specs
) AS linked;
