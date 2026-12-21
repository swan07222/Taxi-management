-- Run as the schema owner after 019. Additive: an older gateway ignores the new payloads.
BEGIN;
-- Assignment changes also wake the passenger, and announce when the offer to the assigned driver
-- lapses ('due:<order>:<time>'). The gateway re-wakes the passenger at that time, whose next read
-- hands the call to the next driver instead of waiting for the minute timer.
CREATE OR REPLACE FUNCTION jdl.assignment_changed() RETURNS trigger LANGUAGE plpgsql
SET search_path = jdl, pg_catalog AS $fn$
DECLARE c text;
BEGIN
  SELECT cell INTO c FROM offers WHERE _id = NEW._id;
  IF c IS NOT NULL THEN PERFORM pg_notify('jdl_changes', 'cell:' || c); END IF;
  PERFORM pg_notify('jdl_changes', 'order:' || NEW._id);
  IF NEW.status = 'pending' AND NEW."assignedTo" IS NOT NULL AND NEW."assignedUntil" IS NOT NULL THEN
    PERFORM pg_notify('jdl_changes', 'due:' || NEW._id || ':' || NEW."assignedUntil");
  END IF;
  RETURN NULL;
END; $fn$;
-- The orders timer drops expired masked-number bindings before revoking live ones.
CREATE INDEX binding_expiry ON jdl."retiredBindings" ("expiresAt");
-- The orders service counts a reporter's recent SOS incidents before raising another.
CREATE INDEX alert_sos_recent ON jdl.alerts ("createdAt") WHERE kind = 'sos';
COMMIT;
