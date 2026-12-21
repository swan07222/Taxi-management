-- Keep the phone cooldown across accounts and quota reservations across replicas.
BEGIN;
ALTER TABLE jdl."smsPhones" ADD COLUMN "sentAt" bigint;
CREATE TABLE jdl."smsBudget" (
  _id text PRIMARY KEY,
  count integer NOT NULL CHECK (count > 0)
);
GRANT SELECT, INSERT, UPDATE ON jdl."smsBudget" TO jdl_orders;
CREATE INDEX sms_expiry ON jdl."smsCodes" ("expiresAt") WHERE "expiresAt" IS NOT NULL;
COMMIT;
