BEGIN TRANSACTION READ ONLY;

WITH
runs_by_type AS (
    SELECT
        10 AS sort_order,
        'prediction_runs_by_type' AS section,
        run_type AS metric_key,
        jsonb_build_object(
            'total_runs', count(*),
            'linked_runs', count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NOT NULL),
            'unlinked_runs', count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NULL),
            'locked_runs', count(*) FILTER (WHERE is_link_locked IS TRUE)
        )::text AS metric_value
    FROM public.prediction_runs
    GROUP BY run_type
),
runs_totals AS (
    SELECT
        20 AS sort_order,
        'prediction_runs_totals' AS section,
        'summary' AS metric_key,
        jsonb_build_object(
            'total_runs', count(*),
            'linked_runs', count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NOT NULL),
            'unlinked_runs', count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NULL),
            'automated_null_job_id_runs', count(*) FILTER (WHERE run_type = 'automated_post_qc' AND job_id IS NULL)
        )::text AS metric_value
    FROM public.prediction_runs
),
runs_duplicates AS (
    SELECT
        30 AS sort_order,
        'prediction_runs_duplicates' AS section,
        'automated_post_qc_job_id' AS metric_key,
        jsonb_build_object(
            'duplicate_groups', count(*),
            'duplicate_rows_beyond_first', coalesce(sum(row_count - 1), 0)
        )::text AS metric_value
    FROM (
        SELECT job_id, count(*) AS row_count
        FROM public.prediction_runs
        WHERE run_type = 'automated_post_qc'
          AND job_id IS NOT NULL
        GROUP BY job_id
        HAVING count(*) > 1
    ) duplicates
),
actuals_summary AS (
    SELECT
        40 AS sort_order,
        'prediction_actuals' AS section,
        'summary' AS metric_key,
        jsonb_build_object(
            'total_actuals', count(*),
            'actuals_24h', count(*) FILTER (WHERE checkpoint = '24h'),
            'actuals_72h', count(*) FILTER (WHERE checkpoint = '72h'),
            'actuals_7d', count(*) FILTER (WHERE checkpoint = '7d'),
            'actuals_30d', count(*) FILTER (WHERE checkpoint = '30d')
        )::text AS metric_value
    FROM public.prediction_actuals
),
calibration_by_platform AS (
    SELECT
        50 AS sort_order,
        'prediction_calibration_by_platform' AS section,
        platform AS metric_key,
        jsonb_build_object(
            'calibration_rows', count(*),
            'total_samples', coalesce(sum(sample_count), 0)
        )::text AS metric_value
    FROM public.prediction_calibration
    GROUP BY platform
),
calibration_hashes AS (
    SELECT
        60 AS sort_order,
        'prediction_calibration_hash' AS section,
        'sha256' AS metric_key,
        jsonb_build_object(
            'row_count', count(*),
            'calibration_values_sha256', encode(
                sha256(
                    convert_to(
                        coalesce(
                            string_agg(
                                concat_ws(
                                    '|',
                                    platform,
                                    content_type,
                                    product_category,
                                    sample_count::text,
                                    coalesce(mean_absolute_percentage_error::text, ''),
                                    coalesce(median_error::text, ''),
                                    coalesce(underprediction_rate::text, ''),
                                    coalesce(overprediction_rate::text, ''),
                                    coalesce(calibration_factor::text, ''),
                                    coalesce(calibration_weights::text, '')
                                ),
                                E'\n'
                                ORDER BY platform, content_type, product_category, id
                            ),
                            ''
                        ),
                        'UTF8'
                    )
                ),
                'hex'
            ),
            'calibration_exact_sha256', encode(
                sha256(
                    convert_to(
                        coalesce(
                            string_agg(
                                concat_ws(
                                    '|',
                                    id::text,
                                    platform,
                                    content_type,
                                    product_category,
                                    sample_count::text,
                                    coalesce(mean_absolute_percentage_error::text, ''),
                                    coalesce(median_error::text, ''),
                                    coalesce(underprediction_rate::text, ''),
                                    coalesce(overprediction_rate::text, ''),
                                    coalesce(calibration_factor::text, ''),
                                    coalesce(calibration_weights::text, ''),
                                    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                                ),
                                E'\n'
                                ORDER BY platform, content_type, product_category, id
                            ),
                            ''
                        ),
                        'UTF8'
                    )
                ),
                'hex'
            )
        )::text AS metric_value
    FROM public.prediction_calibration
),
combined AS (
    SELECT * FROM runs_by_type
    UNION ALL SELECT * FROM runs_totals
    UNION ALL SELECT * FROM runs_duplicates
    UNION ALL SELECT * FROM actuals_summary
    UNION ALL SELECT * FROM calibration_by_platform
    UNION ALL SELECT * FROM calibration_hashes
)
SELECT section, metric_key, metric_value
FROM combined
ORDER BY sort_order, metric_key;

COMMIT;
