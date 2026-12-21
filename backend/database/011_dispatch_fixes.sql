-- Assignment dispatch: throttle re-searching unassigned calls and find drivers holding an offer.
-- Run as schema owner after 010.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;
-- When the server last searched for a driver for this call. Passenger polling searches again
-- only after a few seconds.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS "assignCheckedAt" bigint;
-- Candidates exclude drivers who already hold a live offer on another pending call.
CREATE INDEX IF NOT EXISTS order_assignee ON orders("assignedTo", "assignedUntil")
  WHERE status = 'pending' AND "assignedTo" IS NOT NULL;
COMMIT;
