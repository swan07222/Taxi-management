-- A reservation alone cannot prove that the create-only object has been uploaded.
BEGIN;
CREATE TABLE jdl."confirmedUploads" (
  _id text PRIMARY KEY REFERENCES jdl.uploads(_id) ON DELETE CASCADE,
  "confirmedAt" bigint NOT NULL
);
GRANT SELECT, INSERT ON jdl."confirmedUploads" TO jdl_orders;
GRANT SELECT ON jdl."confirmedUploads" TO jdl_admin;
COMMIT;
