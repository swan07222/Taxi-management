-- Area-limited staff roles: tickets and alerts carry the area of their order (or, without an
-- order, of the driver) so the console can filter them like orders and drivers.
-- Run as schema owner after 009.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS "areaId" text;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS "areaId" text;

CREATE OR REPLACE FUNCTION jdl.record_area() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW."areaId" IS NULL AND NEW."orderId" IS NOT NULL THEN
    SELECT o."areaId" INTO NEW."areaId" FROM jdl.orders o WHERE o._id = NEW."orderId";
  END IF;
  IF NEW."areaId" IS NULL AND NEW."driverId" IS NOT NULL THEN
    SELECT d."areaId" INTO NEW."areaId" FROM jdl.drivers d WHERE d._id = NEW."driverId";
  END IF;
  RETURN NEW;
END; $fn$;
DROP TRIGGER IF EXISTS ticket_area ON tickets;
CREATE TRIGGER ticket_area BEFORE INSERT ON tickets FOR EACH ROW EXECUTE FUNCTION jdl.record_area();
DROP TRIGGER IF EXISTS alert_area ON alerts;
CREATE TRIGGER alert_area BEFORE INSERT ON alerts FOR EACH ROW EXECUTE FUNCTION jdl.record_area();

UPDATE tickets t SET "areaId" = coalesce(
  (SELECT o."areaId" FROM orders o WHERE o._id = t."orderId"),
  (SELECT d."areaId" FROM drivers d WHERE d._id = t."driverId"))
WHERE t."areaId" IS NULL;
UPDATE alerts a SET "areaId" = coalesce(
  (SELECT o."areaId" FROM orders o WHERE o._id = a."orderId"),
  (SELECT d."areaId" FROM drivers d WHERE d._id = a."driverId"))
WHERE a."areaId" IS NULL;

CREATE INDEX IF NOT EXISTS ticket_area_list ON tickets("areaId","createdAt" DESC,_id DESC)
  WHERE "areaId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS alert_area_list ON alerts("areaId","createdAt" DESC,_id DESC)
  WHERE "areaId" IS NOT NULL;
COMMIT;
