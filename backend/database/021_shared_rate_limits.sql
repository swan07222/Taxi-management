-- Map lookup limits shared by every orders function instance, one row per caller and purpose.
BEGIN;
CREATE TABLE jdl."rateLimits" (
  _id text PRIMARY KEY,
  since bigint NOT NULL,
  count integer NOT NULL CHECK (count > 0)
);
GRANT SELECT, INSERT, UPDATE ON jdl."rateLimits" TO jdl_orders;
COMMIT;
