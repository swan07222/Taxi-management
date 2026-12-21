-- Additive upgrade for mixed client versions. Existing SOS details remain readable.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;
ALTER TABLE alerts
  ADD COLUMN "sosKey" text,
  ADD COLUMN location point,
  ADD COLUMN "locationVersion" smallint NOT NULL DEFAULT 0 CHECK ("locationVersion" IN (0,1,2)),
  ADD COLUMN "locationErased" boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT sos_location_erasure CHECK (NOT "locationErased" OR location IS NULL);
CREATE UNIQUE INDEX sos_confirmation ON alerts("sosKey") WHERE "sosKey" IS NOT NULL;
CREATE INDEX sos_by_driver ON alerts("driverId") WHERE kind='sos';

-- Reuse the scoped, payload-free notification. A fix does not change staff response times.
CREATE TRIGGER sos_location_change AFTER UPDATE OF "locationVersion", "locationErased" ON alerts
  FOR EACH ROW WHEN (NEW.kind='sos' AND
    (OLD."locationVersion" <> NEW."locationVersion" OR OLD."locationErased" <> NEW."locationErased"))
  EXECUTE FUNCTION jdl.notify_sos();
COMMIT;
