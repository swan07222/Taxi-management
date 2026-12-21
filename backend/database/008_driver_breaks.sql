-- A driver on a break stays on duty but leaves the dispatch pool. Run as schema owner.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;
ALTER TABLE drivers ADD COLUMN paused boolean NOT NULL DEFAULT false;
GRANT UPDATE (paused) ON drivers TO jdl_admin;
GRANT UPDATE (online) ON "driverPresence" TO jdl_admin;
COMMIT;
