-- Metering kept on the order: the fare rule in force at booking and the running distance driven.
-- Run as schema owner after 009. Additive: older rows keep NULL and are priced from today's rules
-- and their recorded route, as before.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS "fareRule" jsonb CHECK ("fareRule" IS NULL OR jsonb_typeof("fareRule") = 'object'),
  -- Metres driven from boarding, summed per accepted location report. The stored route is thinned
  -- on long trips, so the fare must not be recomputed from it.
  ADD COLUMN IF NOT EXISTS "tripMeters" double precision CHECK ("tripMeters" IS NULL OR "tripMeters" >= 0);

COMMIT;
