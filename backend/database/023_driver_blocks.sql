-- Run as the schema owner after 022 and before the matching service versions. Additive: older
-- services ignore the new table and keep dispatching as before.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

-- A passenger's own list of drivers they never want to be matched with (黑名单). The row id is
-- "<passengerOpenid>:<driverId>", the same shape as declines, so one pair is stored once.
CREATE TABLE "driverBlocks" (
  _id text PRIMARY KEY,
  "passengerOpenid" text NOT NULL REFERENCES users(_id) ON DELETE CASCADE,
  "driverId" text NOT NULL REFERENCES drivers(_id) ON DELETE CASCADE,
  "createdAt" bigint NOT NULL
);
CREATE INDEX driver_blocks_passenger ON "driverBlocks"("passengerOpenid","createdAt" DESC);
CREATE INDEX driver_blocks_driver ON "driverBlocks"("driverId");

GRANT SELECT, INSERT, DELETE ON "driverBlocks" TO jdl_orders;
-- Staff dispatch ranks candidates with the same exclusion.
GRANT SELECT ON "driverBlocks" TO jdl_admin;
COMMIT;
