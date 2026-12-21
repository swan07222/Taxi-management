-- Driver papers, profile and staff re-review of vehicle changes. Run as schema owner.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;
ALTER TABLE drivers
  ADD COLUMN photos jsonb CHECK (photos IS NULL OR jsonb_typeof(photos) = 'object'),
  ADD COLUMN expiry jsonb CHECK (expiry IS NULL OR jsonb_typeof(expiry) = 'object'),
  ADD COLUMN seats integer CHECK (seats IS NULL OR seats BETWEEN 1 AND 9),
  ADD COLUMN avatar text,
  ADD COLUMN tags jsonb CHECK (tags IS NULL OR jsonb_typeof(tags) = 'array'),
  -- Plate, model, seats, papers and dates waiting for staff review.
  ADD COLUMN changes jsonb CHECK (changes IS NULL OR jsonb_typeof(changes) = 'object'),
  ADD COLUMN "changedAt" bigint,
  ADD COLUMN "changeReason" text;
GRANT UPDATE (photos, expiry, seats, changes, "changedAt", "changeReason") ON drivers TO jdl_admin;
CREATE INDEX driver_changes ON drivers("changedAt" DESC, _id DESC) WHERE changes IS NOT NULL;
COMMIT;
