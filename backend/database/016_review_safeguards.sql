-- Run as the schema owner. Keep operational history and erasure requests outside jdl dumps.
BEGIN;
CREATE SCHEMA jdl_control;
REVOKE ALL ON SCHEMA jdl_control FROM PUBLIC;
GRANT USAGE ON SCHEMA jdl_control TO jdl_orders, jdl_admin;
ALTER TABLE jdl."maintenanceJobs" DROP CONSTRAINT "maintenanceJobs_adminId_fkey";
ALTER TABLE jdl."maintenanceJobs" SET SCHEMA jdl_control;
ALTER TABLE jdl."deletionLog" SET SCHEMA jdl_control;
GRANT UPDATE ("requestedAt") ON jdl_control."deletionLog" TO jdl_orders;
-- Serialize even queue insertions from different versions of the admin service.
CREATE UNIQUE INDEX maintenance_one_live ON jdl_control."maintenanceJobs" ((true))
  WHERE status IN ('requested','running');
ALTER TABLE jdl.users DROP CONSTRAINT users_status_check;
ALTER TABLE jdl.users ADD CONSTRAINT users_status_check
  CHECK (status IN ('active','blocked','deleting','erase_pending'));

ALTER TABLE jdl.orders ADD COLUMN "privacyUntil" bigint, ADD COLUMN "notifyToken" text;
GRANT UPDATE ("privacyNumber","privacyBinding","privacyUntil") ON jdl.orders TO jdl_admin;
ALTER TABLE jdl.drivers ADD COLUMN "reviewRevision" text NOT NULL DEFAULT gen_random_uuid()::text;
GRANT UPDATE ("reviewRevision") ON jdl.drivers TO jdl_admin;
ALTER TABLE jdl.announcements ADD COLUMN retired boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT retired_inactive CHECK (NOT retired OR NOT active);
ALTER TABLE jdl.announcements DROP CONSTRAINT "announcements_areaId_fkey",
  ADD FOREIGN KEY ("areaId") REFERENCES jdl.areas(_id) ON DELETE RESTRICT;
CREATE INDEX trip_hotspots ON jdl.orders ("boardedAt","areaId") WHERE status IN ('riding','completed');

-- Only a server-issued path can become a document. No FK to users so cleanup can outlive erasure.
CREATE TABLE jdl.uploads (
  _id text PRIMARY KEY, owner text, kind text NOT NULL, "createdAt" bigint NOT NULL,
  "cleanupAt" bigint, deleting boolean NOT NULL DEFAULT false
);
CREATE INDEX upload_owner ON jdl.uploads(owner);
CREATE INDEX upload_cleanup ON jdl.uploads("cleanupAt") WHERE "cleanupAt" IS NOT NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON jdl.uploads TO jdl_orders;
GRANT SELECT ON jdl.uploads TO jdl_admin;

-- Re-evaluate both approved and pending images together so promotion never deletes a live file.
CREATE FUNCTION jdl.track_documents() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE uid text;
BEGIN
  uid := coalesce(NEW."boundOpenid", OLD."boundOpenid");
  IF uid IS NULL THEN RETURN NEW; END IF;
  UPDATE jdl.uploads u SET "cleanupAt" = CASE WHEN
    u._id = NEW.avatar OR u._id IN (
      SELECT value FROM jsonb_each_text(NEW.photos)
      UNION ALL SELECT value FROM jsonb_each_text(NEW.changes->'photos')
    ) THEN NULL ELSE (extract(epoch FROM clock_timestamp())*1000)::bigint END
  WHERE u.owner=uid AND NOT u.deleting AND (u."cleanupAt" IS NULL OR
    u._id=NEW.avatar OR u._id IN (SELECT value FROM jsonb_each_text(NEW.photos)
      UNION ALL SELECT value FROM jsonb_each_text(NEW.changes->'photos')));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION jdl.track_documents() FROM PUBLIC;
CREATE TRIGGER track_documents AFTER INSERT OR UPDATE OF avatar, photos, changes, "boundOpenid"
  ON jdl.drivers FOR EACH ROW EXECUTE FUNCTION jdl.track_documents();

-- A retired binding is never returned to a client. The orders timer retries provider revocation.
CREATE TABLE jdl."retiredBindings" (_id text PRIMARY KEY, "expiresAt" bigint NOT NULL,"retryAt" bigint NOT NULL DEFAULT 0);
CREATE INDEX binding_retry ON jdl."retiredBindings" ("retryAt","expiresAt");
GRANT SELECT, INSERT, UPDATE, DELETE ON jdl."retiredBindings" TO jdl_orders;
GRANT INSERT ON jdl."retiredBindings" TO jdl_admin;
CREATE FUNCTION jdl.retire_binding() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF coalesce(OLD."privacyBinding",'') <> '' AND OLD."privacyBinding" NOT LIKE 'claim:%'
     AND OLD."privacyBinding" IS DISTINCT FROM NEW."privacyBinding" THEN
    INSERT INTO jdl."retiredBindings" (_id,"expiresAt") VALUES (OLD."privacyBinding",coalesce(OLD."privacyUntil",
      (extract(epoch FROM clock_timestamp())*1000)::bigint+7200000)) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retire_binding AFTER UPDATE OF "privacyBinding" ON jdl.orders
  FOR EACH ROW EXECUTE FUNCTION jdl.retire_binding();
COMMIT;
