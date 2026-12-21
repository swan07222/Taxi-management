-- Review fixes: redispatch after a driver cancel, passenger notifications beyond acceptance,
-- the telemetry watchdog and the late-driver cancel reason. Run as schema owner after 012.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

-- Driver-to-pickup distance at acceptance: a passenger who cancels with 司机迟迟未到 is not at
-- fault when the driver got no closer.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "acceptMeters" integer;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "driverStalled" boolean;
-- A driver cancel for 车辆故障 or 道路无法通行 puts the call back to pending, at most twice.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS redispatches integer NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "redispatchedAt" bigint;
-- A decline row written when a driver handed the call back, so a retried cancel is recognised.
ALTER TABLE declines ADD COLUMN IF NOT EXISTS redispatch boolean NOT NULL DEFAULT false;
-- The subscription messages the passenger accepted and the event the outbox should deliver.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subscriptions jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "notifyEvent" text;
-- The last time the watchdog raised a lost-telemetry alert for a running trip.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "silentAlertAt" bigint;
-- A running trip whose driver stopped reporting raises a 'silent' alert.
ALTER TABLE alerts DROP CONSTRAINT IF EXISTS alerts_kind_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_kind_check
  CHECK (kind IN ('detour','longStop','fatigue','frequentCancel','fareChange','sos','silent'));
CREATE INDEX IF NOT EXISTS open_sos ON alerts("createdAt") WHERE kind = 'sos' AND NOT handled;
-- Unassigned 指派 calls are retried by the timer, not only while the passenger polls.
CREATE INDEX IF NOT EXISTS order_unassigned ON orders("assignCheckedAt")
  WHERE status = 'pending' AND "assignedTo" IS NULL;
-- Pending deletions are listed here so a restore from an older backup can re-apply them.
CREATE TABLE IF NOT EXISTS "deletionLog" (
  _id text PRIMARY KEY,
  "requestedAt" bigint NOT NULL
);
GRANT SELECT, INSERT ON "deletionLog" TO jdl_orders;
GRANT SELECT ON "deletionLog" TO jdl_admin;

-- Staff dispatch tools: offer a call to one driver, extend its wait, or take it back from a
-- driver who is not moving. Closing a stuck trip also records the driver's last trip time.
GRANT UPDATE ("expiresAt", "driverId", "acceptedAt", "arrivedAt", "assignTried", "assignCheckedAt",
  redispatches, "redispatchedAt", "acceptMeters", "notifyEvent", "notifyAt", "notifyAttempts")
  ON orders TO jdl_admin;
GRANT SELECT, INSERT, UPDATE ON offers TO jdl_admin;
-- The 009 trigger names offers without a schema. Staff connections do not have jdl on their
-- search path, so any staff change to assignedTo (指派, releasing a banned driver's offer) failed.
ALTER FUNCTION assignment_changed() SET search_path = jdl, pg_catalog;
GRANT SELECT, INSERT ON declines TO jdl_admin;
GRANT UPDATE (redispatch) ON declines TO jdl_admin;
GRANT UPDATE ("lastTripAt") ON drivers TO jdl_admin;

COMMIT;
