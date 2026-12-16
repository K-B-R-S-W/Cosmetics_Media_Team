-- migration 073: minutes each staff member spends on the site, per Sri Lanka day.
--
-- Additive and non-destructive: one new table and one new function, both reachable
-- only with the service-role key. The frontend calls record_user_activity() from a
-- once-a-minute heartbeat; the owner-only Team > Time report reads the table.
-- Safe to re-run.

BEGIN;

CREATE TABLE IF NOT EXISTS public.user_activity_days (
    user_id     UUID        NOT NULL,
    day         DATE        NOT NULL,
    minutes     INTEGER     NOT NULL DEFAULT 0 CHECK (minutes >= 0),
    first_seen  TIMESTAMPTZ NOT NULL,
    last_seen   TIMESTAMPTZ NOT NULL,
    last_minute TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (user_id, day)
);

CREATE INDEX IF NOT EXISTS user_activity_days_day_idx ON public.user_activity_days (day);

-- One heartbeat. Each clock minute is credited at most once per user, however many
-- tabs or devices report it. A gap of up to 5 minutes is credited in full (browsers
-- throttle timers in background tabs); after a longer silence (sleep, closed laptop,
-- the 2 hour idle pause) only the current minute counts.
CREATE OR REPLACE FUNCTION public.record_user_activity(p_user UUID, p_now TIMESTAMPTZ DEFAULT now())
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_minute TIMESTAMPTZ := date_trunc('minute', p_now);
    v_day    DATE        := (p_now AT TIME ZONE 'Asia/Colombo')::date;
    v_last   TIMESTAMPTZ;
    v_credit INTEGER := 1;
    v_gap    INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_user::text, 73));

    SELECT max(d.last_minute) INTO v_last
      FROM public.user_activity_days d
     WHERE d.user_id = p_user;

    IF v_last IS NOT NULL THEN
        IF v_minute <= v_last THEN
            RETURN;
        END IF;
        v_gap := floor(extract(epoch FROM (v_minute - v_last)) / 60);
        IF v_gap <= 5 THEN
            v_credit := v_gap;
        END IF;
    END IF;

    INSERT INTO public.user_activity_days AS d (user_id, day, minutes, first_seen, last_seen, last_minute)
    VALUES (p_user, v_day, v_credit, p_now, p_now, v_minute)
    ON CONFLICT (user_id, day) DO UPDATE
        SET minutes = d.minutes + excluded.minutes, last_seen = excluded.last_seen, last_minute = excluded.last_minute
        WHERE d.user_id = excluded.user_id;
END;
$$;

ALTER TABLE public.user_activity_days ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_activity_days FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_activity_days TO service_role;
REVOKE ALL ON FUNCTION public.record_user_activity(UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_user_activity(UUID, TIMESTAMPTZ) TO service_role;

COMMIT;
