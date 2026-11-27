-- CHECKPOINT 11B-4 / 0d.5: brand key repair, insert-only.
--
-- Only the UNAMBIGUOUS fragment aliases can live in a 1:1 alias table. The
-- store-name resolutions (naturalcosmeticslk, libertystorelk, essentialslk) are
-- NOT here on purpose: one store name maps to dozens of different brands
-- depending on the offer's title, so the brand is per-ROW data derived from the
-- title, and encoding any single target would be wrong.
--
-- Additive only: INSERT ... ON CONFLICT DO NOTHING. No row is updated or
-- deleted, no constraint is touched, and re-running is a no-op.

INSERT INTO public.product_intel_brand_aliases (alias_key, canonical_key) VALUES
    ('3w', '3wclinic'),
    ('4k', '4kplus'),
    ('b', 'bblab'),
    ('bb', 'bblab'),
    ('fade', 'fadeout'),
    ('i', 'idewcare'),
    ('im', 'imfrom'),
    ('k', 'ksecret'),
    ('qa', 'qanda'),
    ('some', 'somebymi'),
    ('st', 'stives'),
    ('tresemm', 'tresemme'),
    ('vt', 'vtcosmetics')
ON CONFLICT (alias_key) DO NOTHING;
