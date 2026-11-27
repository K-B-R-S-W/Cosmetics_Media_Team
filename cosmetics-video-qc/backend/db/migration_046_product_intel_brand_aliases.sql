-- CHECKPOINT 11B-2 0.3: the five owner-approved brand merges, as data.
--
-- The same five aliases are also in the code's DEFAULT_BRAND_ALIASES so a fresh
-- environment merges them without a database round-trip. Recording them here
-- makes the merge editable and auditable, which is what the owner asked for.
--
-- Additive only: INSERT ... ON CONFLICT DO NOTHING. No row is updated or
-- deleted, no constraint is touched, and re-running is a no-op.

INSERT INTO public.product_intel_brand_aliases (alias_key, canonical_key) VALUES
    ('beautyjoseon', 'beautyofjoseon'),
    ('purito', 'puritoseoul'),
    ('axis', 'axisy'),
    ('haruharu', 'haruharuwonder'),
    ('victorias', 'victoriassecret'),
    ('victoriasecret', 'victoriassecret')
ON CONFLICT (alias_key) DO NOTHING;
