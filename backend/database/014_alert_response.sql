BEGIN;
SET LOCAL search_path = jdl, pg_catalog;
ALTER TABLE alerts ADD COLUMN "responseState" text NOT NULL DEFAULT 'open'
  CHECK ("responseState" IN ('open','claimed','investigating','escalated','resolved')),
  ADD COLUMN reporter text CHECK (reporter IN ('driver','passenger')),
  ADD COLUMN responder text, ADD COLUMN "respondedAt" bigint;
UPDATE alerts SET "responseState"='resolved', "respondedAt"="handledAt" WHERE handled;
CREATE INDEX alert_unclaimed ON alerts("createdAt" DESC)
  WHERE kind='sos' AND NOT handled AND "responseState" IN ('open','escalated');

-- Only wake clients. All reads still go through the scoped admin API.
CREATE FUNCTION jdl.notify_sos() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_notify('jdl_changes', 'sos');
  IF NEW."areaId" IS NOT NULL THEN
    PERFORM pg_notify('jdl_changes', 'sos:' || NEW."areaId");
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sos_response AFTER INSERT OR UPDATE OF "responseState", handled ON alerts
  FOR EACH ROW WHEN (NEW.kind='sos') EXECUTE FUNCTION jdl.notify_sos();
COMMIT;
