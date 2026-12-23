-- Run as the schema owner after 021 and before the matching service versions. Additive: older
-- services ignore the new column.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

-- A pickup inside a key area (重点区域) belongs to the enclosing city, whose drivers and staff serve
-- it. The key area is kept beside it for its own rules and for staff limited to it. Rows written
-- before this keep the key area in "areaId".
ALTER TABLE orders ADD COLUMN "zoneId" text;
ALTER TABLE tickets ADD COLUMN "zoneId" text;
ALTER TABLE alerts ADD COLUMN "zoneId" text;
CREATE INDEX order_zone ON orders("zoneId","createdAt" DESC,_id DESC) WHERE "zoneId" IS NOT NULL;
CREATE INDEX ticket_zone_list ON tickets("zoneId","createdAt" DESC,_id DESC) WHERE "zoneId" IS NOT NULL;
CREATE INDEX alert_zone_list ON alerts("zoneId","createdAt" DESC,_id DESC) WHERE "zoneId" IS NOT NULL;

CREATE OR REPLACE FUNCTION jdl.record_area() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW."areaId" IS NULL AND NEW."orderId" IS NOT NULL THEN
    SELECT o."areaId" INTO NEW."areaId" FROM jdl.orders o WHERE o._id = NEW."orderId";
  END IF;
  IF NEW."zoneId" IS NULL AND NEW."orderId" IS NOT NULL THEN
    SELECT o."zoneId" INTO NEW."zoneId" FROM jdl.orders o WHERE o._id = NEW."orderId";
  END IF;
  IF NEW."areaId" IS NULL AND NEW."driverId" IS NOT NULL THEN
    SELECT d."areaId" INTO NEW."areaId" FROM jdl.drivers d WHERE d._id = NEW."driverId";
  END IF;
  RETURN NEW;
END; $fn$;

-- Staff limited to a key area listen on its own channel.
CREATE OR REPLACE FUNCTION jdl.notify_sos() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_notify('jdl_changes', 'sos');
  IF NEW."areaId" IS NOT NULL THEN
    PERFORM pg_notify('jdl_changes', 'sos:' || NEW."areaId");
  END IF;
  IF NEW."zoneId" IS NOT NULL THEN
    PERFORM pg_notify('jdl_changes', 'sos:' || NEW."zoneId");
  END IF;
  RETURN NEW;
END $$;

-- 指派 and 改派 ask the orders service to message drivers again.
GRANT UPDATE ("alertsChecked") ON orders TO jdl_admin;
COMMIT;
