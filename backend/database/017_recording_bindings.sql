-- Provider revocation can finish before the provider posts a call recording.
BEGIN;
CREATE TABLE jdl."recordingBindings" (
  _id text PRIMARY KEY,
  "orderId" text NOT NULL REFERENCES jdl.orders(_id) ON DELETE CASCADE,
  "expiresAt" bigint NOT NULL
);
CREATE INDEX recording_binding_expiry ON jdl."recordingBindings" ("expiresAt");
CREATE INDEX recording_binding_order ON jdl."recordingBindings" ("orderId");
GRANT SELECT, INSERT ON jdl."recordingBindings" TO jdl_admin, jdl_orders;
GRANT DELETE ON jdl."recordingBindings" TO jdl_orders;

CREATE FUNCTION jdl.keep_recording_binding() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD."passengerOpenid" IS NOT NULL AND NEW."passengerOpenid" IS NULL THEN
    DELETE FROM jdl."recordingBindings" WHERE "orderId" = OLD._id;
  ELSIF coalesce(OLD."privacyBinding",'') <> '' AND OLD."privacyBinding" NOT LIKE 'claim:%'
      AND OLD."privacyBinding" IS DISTINCT FROM NEW."privacyBinding" THEN
    -- Keep only the provider ID for 24 hours after retirement or expiry, whichever is later.
    INSERT INTO jdl."recordingBindings" (_id,"orderId","expiresAt")
    VALUES (OLD."privacyBinding", OLD._id,
      greatest(OLD."privacyUntil", (extract(epoch FROM clock_timestamp())*1000)::bigint) + 86400000)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER keep_recording_binding AFTER UPDATE OF "privacyBinding", "passengerOpenid" ON jdl.orders
  FOR EACH ROW EXECUTE FUNCTION jdl.keep_recording_binding();
COMMIT;
