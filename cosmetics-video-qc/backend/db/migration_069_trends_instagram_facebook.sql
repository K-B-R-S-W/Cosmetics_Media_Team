-- 069: default Instagram and Facebook Trend sources.
--
-- Additive and idempotent: INSERT ... ON CONFLICT DO NOTHING only. No schema change,
-- no DROP / UPDATE / DELETE. (term, kind) is already unique, and platforms are told
-- apart by kind: 'instagram_search' and 'facebook_search'.
--
-- Instagram keywords are SINGLE words (the actor answers nothing else); Facebook
-- terms are normal search phrases. Everything here can be edited or switched off in
-- Settings -> Trends Sources.

INSERT INTO public.trend_seeds (term, kind, is_active, platform, category, region) VALUES
    ('skincare',            'instagram_search', TRUE, 'instagram', 'skincare',         'global'),
    ('skincareroutine',     'instagram_search', TRUE, 'instagram', 'skincare',         'global'),
    ('grwm',                'instagram_search', TRUE, 'instagram', 'skincare',         'global'),
    ('skit',                'instagram_search', TRUE, 'instagram', 'skits',            'global'),
    ('glowup',              'instagram_search', TRUE, 'instagram', 'before-after',     'global'),
    ('srilankabeauty',      'instagram_search', TRUE, 'instagram', 'sri-lanka',        'lk'),
    ('skincare skit',       'facebook_search',  TRUE, 'facebook',  'skincare-skits',   'global'),
    ('beauty advisor skit', 'facebook_search',  TRUE, 'facebook',  'skincare-skits',   'global'),
    ('retail worker skit',  'facebook_search',  TRUE, 'facebook',  'workplace-retail', 'global'),
    ('skincare routine',    'facebook_search',  TRUE, 'facebook',  'skincare',         'global'),
    ('sri lanka skincare',  'facebook_search',  TRUE, 'facebook',  'sri-lanka',        'lk')
ON CONFLICT (term, kind) DO NOTHING;
