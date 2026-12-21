-- Run as the schema owner with application traffic paused.
BEGIN;
CREATE INDEX order_binding_expiry ON jdl.orders ("privacyUntil" NULLS FIRST)
  WHERE "privacyBinding" IS NOT NULL AND "privacyBinding" NOT LIKE 'claim:%';

-- Remove access to recordings on trips anonymized before this migration.
UPDATE jdl.recordings r SET "orderId"=NULL, url=NULL
FROM jdl.orders o WHERE o._id=r."orderId" AND o."passengerOpenid" IS NULL;

-- Only this trigger may detach recordings on behalf of the orders service.
CREATE FUNCTION jdl.erase_order_recordings() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE jdl.recordings SET "orderId"=NULL, url=NULL WHERE "orderId" = OLD._id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jdl.erase_order_recordings() FROM PUBLIC;
CREATE TRIGGER erase_order_recordings AFTER UPDATE OF "passengerOpenid" ON jdl.orders
  FOR EACH ROW WHEN (OLD."passengerOpenid" IS NOT NULL AND NEW."passengerOpenid" IS NULL)
  EXECUTE FUNCTION jdl.erase_order_recordings();

CREATE OR REPLACE FUNCTION jdl.keep_recording_binding() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  IF OLD."passengerOpenid" IS NOT NULL AND NEW."passengerOpenid" IS NULL THEN
    DELETE FROM jdl."recordingBindings" WHERE "orderId" = OLD._id;
  ELSIF NEW."passengerOpenid" IS NOT NULL
      AND coalesce(OLD."privacyBinding",'') <> '' AND OLD."privacyBinding" NOT LIKE 'claim:%'
      AND OLD."privacyBinding" IS DISTINCT FROM NEW."privacyBinding"
      AND OLD."privacyUntil" > (extract(epoch FROM clock_timestamp())*1000)::bigint - 86400000 THEN
    -- A late renewal or timer must never restart the 24-hour grace period.
    INSERT INTO jdl."recordingBindings" (_id,"orderId","expiresAt")
    VALUES (OLD."privacyBinding", OLD._id, OLD."privacyUntil" + 86400000)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

-- A naturally expired number no longer needs a provider revocation request.
CREATE OR REPLACE TRIGGER retire_binding AFTER UPDATE OF "privacyBinding" ON jdl.orders
  FOR EACH ROW WHEN (OLD."privacyUntil" IS NULL OR
    OLD."privacyUntil" > (extract(epoch FROM clock_timestamp())*1000)::bigint)
  EXECUTE FUNCTION jdl.retire_binding();
COMMIT;
