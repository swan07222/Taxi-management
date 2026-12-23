-- Run as the schema owner after 023 and before the matching service versions. Additive: older
-- services ignore the new table.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

-- 动态: a feed passengers and drivers can read. Staff post to it directly; a driver's post waits
-- for staff approval before anyone else sees it.
CREATE TABLE "feedPosts" (
  _id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('driver', 'staff')),
  "driverId" text REFERENCES drivers(_id) ON DELETE CASCADE,
  "adminId" text REFERENCES admins(_id),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 500),
  status text NOT NULL CHECK (status IN ('pending', 'published', 'rejected', 'withdrawn')),
  reason text NOT NULL DEFAULT '',
  "reviewerId" text REFERENCES admins(_id),
  "reviewedAt" bigint,
  "createdAt" bigint NOT NULL,
  CHECK ((kind = 'driver') = ("driverId" IS NOT NULL))
);
CREATE INDEX feed_published ON "feedPosts"("createdAt" DESC, _id DESC) WHERE status = 'published';
CREATE INDEX feed_pending ON "feedPosts"("createdAt" DESC, _id DESC) WHERE status = 'pending';
CREATE INDEX feed_driver ON "feedPosts"("driverId", "createdAt" DESC) WHERE "driverId" IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON "feedPosts" TO jdl_orders;
GRANT SELECT, INSERT, UPDATE ON "feedPosts" TO jdl_admin;
COMMIT;
