-- Part B Step 7: two real Cosmetics.lk posts on isolated TEST runs (is_test = true).
-- Run Section 1 ONCE, only after Step 5 (cron) is verified. A second run = a second Apify charge.
-- published_at values were decoded from the post IDs (UTC). Check them against the apps first.

-- Section 1: seed and link. Save test_batch_id and both prediction_run_id values.
WITH batch AS (SELECT gen_random_uuid() AS id),
posts(platform, url, pub) AS (VALUES
  ('tiktok', 'https://www.tiktok.com/@cosmetics.lk/video/7714315059018714389', '2026-12-01T12:42:20Z'::timestamptz),
  ('instagram', 'https://www.instagram.com/p/DgAYotxtVej/', '2026-11-21T13:54:35Z'::timestamptz)
),
ins AS (
  INSERT INTO public.prediction_runs
    (platform, run_type, p25_views, p50_views, p75_views, confidence_score, is_test, test_batch_id)
  SELECT p.platform, 'automated_post_qc', 8000, 10000, 12000, 0.850, true, b.id
  FROM posts p CROSS JOIN batch b
  RETURNING id, platform, test_batch_id
)
SELECT ins.test_batch_id, ins.platform, l.outcome, l.prediction_run_id, l.jobs_created
FROM ins JOIN posts p USING (platform)
CROSS JOIN LATERAL public.link_prediction_post(ins.id, p.url, NULL, p.pub,
  (SELECT jsonb_agg(jsonb_build_object(
     'checkpoint', w.cp, 'status', 'pending',
     'due_at', p.pub + make_interval(hours => w.due),
     'grace_ends_at', p.pub + make_interval(hours => w.grace),
     'late_ends_at', p.pub + make_interval(hours => w.late)))
   FROM (VALUES ('24h',24,30,72), ('72h',72,84,168), ('7d',168,192,720), ('30d',720,792,888))
     AS w(cp, due, grace, late))
) AS l;

-- Section 2: results (run a few minutes later)
-- SELECT r.platform, j.checkpoint, j.status, j.attempts, j.last_error_code, j.apify_cost_usd,
--        a.status AS actual_status, a.actual_views, a.actual_likes, a.actual_comments
-- FROM public.prediction_checkpoint_jobs j
-- JOIN public.prediction_runs r ON r.id = j.prediction_run_id
-- LEFT JOIN public.prediction_actuals a ON a.job_id = j.id
-- WHERE r.is_test
-- ORDER BY r.platform, j.due_at;

-- Section 3: afterwards, clean up with prediction_checkpoint_qa_cleanup.sql using the saved ids.
