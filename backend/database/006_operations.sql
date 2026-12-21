-- Run as schema owner after resolving duplicate active or suspended plates.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;
CREATE UNIQUE INDEX registered_plate ON drivers (upper(regexp_replace(plate,'[[:space:]·]','','g')))
 WHERE status IN ('active','disabled');
ALTER TABLE admins ADD COLUMN "staffRole" text NOT NULL DEFAULT 'viewer'
 CHECK ("staffRole" IN ('owner','operations','support','viewer'));
ALTER TABLE orders ADD COLUMN "alertsChecked" boolean NOT NULL DEFAULT false;
ALTER TABLE "driverPresence" ADD COLUMN "alertUntil" bigint;
CREATE INDEX driver_alerts ON "driverPresence"("alertUntil") WHERE "alertUntil" IS NOT NULL;
COMMIT;
