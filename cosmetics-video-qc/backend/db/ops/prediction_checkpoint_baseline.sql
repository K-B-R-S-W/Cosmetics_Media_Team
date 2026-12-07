BEGIN TRANSACTION READ ONLY;

SELECT
    run_type,
    count(*) AS total_runs,
    count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NOT NULL) AS linked_runs,
    count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NULL) AS unlinked_runs,
    count(*) FILTER (WHERE is_link_locked IS TRUE) AS locked_runs
FROM public.prediction_runs
GROUP BY run_type
ORDER BY run_type;

SELECT
    count(*) AS total_runs,
    count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NOT NULL) AS linked_runs,
    count(*) FILTER (WHERE nullif(btrim(published_post_url), '') IS NULL) AS unlinked_runs,
    count(*) FILTER (WHERE run_type = 'automated_post_qc' AND job_id IS NULL) AS automated_null_job_id_runs
FROM public.prediction_runs;

SELECT
    count(*) AS duplicate_automated_job_groups,
    coalesce(sum(row_count - 1), 0) AS duplicate_automated_job_rows
FROM (
    SELECT job_id, count(*) AS row_count
    FROM public.prediction_runs
    WHERE run_type = 'automated_post_qc'
      AND job_id IS NOT NULL
    GROUP BY job_id
    HAVING count(*) > 1
) duplicates;

SELECT
    count(*) AS total_actuals,
    count(*) FILTER (WHERE checkpoint = '24h') AS actuals_24h,
    count(*) FILTER (WHERE checkpoint = '72h') AS actuals_72h,
    count(*) FILTER (WHERE checkpoint = '7d') AS actuals_7d,
    count(*) FILTER (WHERE checkpoint = '30d') AS actuals_30d
FROM public.prediction_actuals;

SELECT
    platform,
    count(*) AS calibration_rows,
    coalesce(sum(sample_count), 0) AS total_samples
FROM public.prediction_calibration
GROUP BY platform
ORDER BY platform;

SELECT
    count(*) AS calibration_row_count,
    encode(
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
    ) AS calibration_values_sha256,
    encode(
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
    ) AS calibration_exact_sha256
FROM public.prediction_calibration;

COMMIT;
