-- Trips through to drop-off with fares, assignment, ratings, tickets, risk alerts, areas and
-- configurable staff roles. Run as schema owner after 008.
BEGIN;
SET LOCAL search_path = jdl, pg_catalog;

-- Orders: a trip now runs from boarding (riding) to drop-off (completed).
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_check;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_check1;
ALTER TABLE orders
  ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending','accepted','arrived','riding','completed','cancelled','expired')),
  ADD CONSTRAINT orders_driver_check
    CHECK (status NOT IN ('accepted','arrived','riding','completed') OR "driverId" IS NOT NULL),
  ADD CONSTRAINT orders_passenger_check
    CHECK (status NOT IN ('pending','accepted','arrived','riding') OR "passengerOpenid" IS NOT NULL),
  ADD COLUMN "boardedAt" bigint,
  ADD COLUMN "areaId" text,
  ADD COLUMN note text CHECK (note IS NULL OR length(note) <= 60),
  ADD COLUMN "estimateMeters" integer,
  ADD COLUMN fare jsonb CHECK (fare IS NULL OR jsonb_typeof(fare) = 'object'),
  ADD COLUMN route jsonb CHECK (route IS NULL OR jsonb_typeof(route) = 'array'),
  ADD COLUMN adjustments jsonb CHECK (adjustments IS NULL OR jsonb_typeof(adjustments) = 'array'),
  ADD COLUMN contacts jsonb CHECK (contacts IS NULL OR jsonb_typeof(contacts) = 'array'),
  -- Assignment mode: the driver who holds the offer, until when, and who already had it.
  ADD COLUMN "assignedTo" text REFERENCES drivers(_id),
  ADD COLUMN "assignedUntil" bigint,
  ADD COLUMN "assignTried" text[],
  -- Cancellation responsibility, defaulted by rule and changeable by staff.
  ADD COLUMN fault text CHECK (fault IS NULL OR fault IN ('driver','passenger','platform','none')),
  ADD COLUMN "faultBy" text,
  ADD COLUMN "shareToken" text,
  ADD COLUMN "shareUntil" bigint,
  ADD COLUMN rated boolean NOT NULL DEFAULT false,
  ADD COLUMN "stopAlertAt" bigint,
  ADD COLUMN "privacyNumber" text,
  ADD COLUMN "privacyBinding" text;
DROP INDEX one_passenger_booking;
DROP INDEX one_driver_booking;
CREATE UNIQUE INDEX one_passenger_booking ON orders("passengerOpenid")
  WHERE status IN ('pending','accepted','arrived','riding');
CREATE UNIQUE INDEX one_driver_booking ON orders("driverId") WHERE status IN ('accepted','arrived','riding');
CREATE UNIQUE INDEX order_share ON orders("shareToken") WHERE "shareToken" IS NOT NULL;
CREATE INDEX order_assignment ON orders("assignedUntil") WHERE status='pending' AND "assignedTo" IS NOT NULL;
CREATE INDEX order_area ON orders("areaId","createdAt" DESC,_id DESC) WHERE "areaId" IS NOT NULL;
CREATE INDEX trip_review ON orders("boardedAt") WHERE status='riding';

CREATE OR REPLACE FUNCTION pickup_changed() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_notify('jdl_changes', 'order:' || NEW._id);
  RETURN NULL;
END; $fn$;
DROP TRIGGER pickup_events ON orders;
CREATE TRIGGER pickup_events AFTER UPDATE OF status ON orders
  FOR EACH ROW WHEN (OLD.status IN ('accepted','arrived','riding') AND NEW.status <> OLD.status)
  EXECUTE FUNCTION pickup_changed();
-- Assignment changes wake the drivers listening to the call's map cell.
CREATE FUNCTION assignment_changed() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE c text;
BEGIN
  SELECT cell INTO c FROM offers WHERE _id = NEW._id;
  IF c IS NOT NULL THEN PERFORM pg_notify('jdl_changes', 'cell:' || c); END IF;
  RETURN NULL;
END; $fn$;
CREATE TRIGGER assignment_events AFTER UPDATE OF "assignedTo" ON orders
  FOR EACH ROW WHEN (NEW."assignedTo" IS DISTINCT FROM OLD."assignedTo")
  EXECUTE FUNCTION assignment_changed();

-- Drivers: statistics, service score, offer eligibility, bans and face check results.
ALTER TABLE drivers DROP CONSTRAINT IF EXISTS drivers_status_check;
ALTER TABLE drivers
  ADD CONSTRAINT drivers_status_check
    CHECK (status IN ('pending','rejected','disabled','banned','active','deleted')),
  ADD COLUMN stats jsonb CHECK (stats IS NULL OR jsonb_typeof(stats) = 'object'),
  ADD COLUMN score integer NOT NULL DEFAULT 100 CHECK (score BETWEEN 0 AND 100),
  ADD COLUMN "dispatchEnabled" boolean NOT NULL DEFAULT true,
  ADD COLUMN "areaId" text,
  ADD COLUMN "onlineSince" bigint,
  ADD COLUMN "lastTripAt" bigint,
  ADD COLUMN "fatigueAlertAt" bigint,
  ADD COLUMN "faceCheck" jsonb CHECK ("faceCheck" IS NULL OR jsonb_typeof("faceCheck") = 'object');
CREATE INDEX driver_score ON drivers(score, _id) WHERE status = 'active';

-- Passengers: nickname, counters and a flag after repeated upheld complaints.
ALTER TABLE users
  ADD COLUMN nickname text CHECK (nickname IS NULL OR length(nickname) <= 20),
  ADD COLUMN stats jsonb CHECK (stats IS NULL OR jsonb_typeof(stats) = 'object'),
  ADD COLUMN flagged boolean NOT NULL DEFAULT false;
CREATE INDEX passenger_flagged ON users("createdAt" DESC,_id DESC) WHERE flagged;

ALTER TABLE settings
  ADD COLUMN dispatch jsonb CHECK (dispatch IS NULL OR jsonb_typeof(dispatch) = 'object'),
  ADD COLUMN fare jsonb CHECK (fare IS NULL OR jsonb_typeof(fare) = 'object'),
  ADD COLUMN hotline text,
  ADD COLUMN faq jsonb CHECK (faq IS NULL OR jsonb_typeof(faq) = 'array');

CREATE TABLE declines (
  _id text PRIMARY KEY, "orderId" text NOT NULL REFERENCES orders(_id) ON DELETE CASCADE,
  "driverId" text NOT NULL REFERENCES drivers(_id), reason text NOT NULL,
  assigned boolean NOT NULL DEFAULT false, "createdAt" bigint NOT NULL
);
CREATE UNIQUE INDEX decline_once ON declines("orderId","driverId");
CREATE INDEX decline_driver ON declines("driverId","createdAt" DESC);

CREATE TABLE ratings (
  _id text PRIMARY KEY REFERENCES orders(_id) ON DELETE CASCADE,
  "driverId" text NOT NULL REFERENCES drivers(_id),
  "passengerOpenid" text REFERENCES users(_id) ON DELETE SET NULL,
  stars integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  tags jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tags) = 'array'),
  comment text NOT NULL DEFAULT '', "createdAt" bigint NOT NULL
);
CREATE INDEX rating_driver ON ratings("driverId","createdAt" DESC,_id DESC);

CREATE TABLE tickets (
  _id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('complaint','appeal','dispute','fare','feedback')),
  "orderId" text REFERENCES orders(_id) ON DELETE SET NULL,
  "fromRole" text NOT NULL CHECK ("fromRole" IN ('passenger','driver','staff')),
  "fromOpenid" text REFERENCES users(_id) ON DELETE SET NULL,
  "driverId" text REFERENCES drivers(_id),
  "passengerOpenid" text REFERENCES users(_id) ON DELETE SET NULL,
  category text NOT NULL, content text NOT NULL CHECK (length(content) <= 500),
  status text NOT NULL CHECK (status IN ('open','assigned','resolved','closed')),
  assignee text REFERENCES admins(_id),
  fault text CHECK (fault IS NULL OR fault IN ('driver','passenger','platform','none')),
  compensation integer NOT NULL DEFAULT 0 CHECK (compensation >= 0),
  deduction integer NOT NULL DEFAULT 0 CHECK (deduction BETWEEN 0 AND 100),
  resolution text, "parentId" text REFERENCES tickets(_id),
  history jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(history) = 'array'),
  "createdAt" bigint NOT NULL, "resolvedAt" bigint
);
CREATE INDEX ticket_list ON tickets("createdAt" DESC,_id DESC);
CREATE INDEX ticket_status ON tickets(status,"createdAt" DESC,_id DESC);
CREATE INDEX ticket_driver ON tickets("driverId","createdAt" DESC) WHERE "driverId" IS NOT NULL;
CREATE INDEX ticket_passenger ON tickets("passengerOpenid") WHERE "passengerOpenid" IS NOT NULL;
CREATE INDEX ticket_from ON tickets("fromOpenid","createdAt" DESC) WHERE "fromOpenid" IS NOT NULL;
CREATE UNIQUE INDEX one_complaint ON tickets("orderId","fromOpenid") WHERE kind = 'complaint';
CREATE UNIQUE INDEX one_appeal ON tickets("parentId") WHERE kind = 'appeal';

CREATE TABLE alerts (
  _id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('detour','longStop','fatigue','frequentCancel','fareChange','sos')),
  "orderId" text REFERENCES orders(_id) ON DELETE SET NULL,
  "driverId" text REFERENCES drivers(_id),
  "passengerOpenid" text REFERENCES users(_id) ON DELETE SET NULL,
  detail text NOT NULL, "createdAt" bigint NOT NULL,
  handled boolean NOT NULL DEFAULT false, "handledBy" text REFERENCES admins(_id), "handledAt" bigint, note text
);
CREATE INDEX alert_list ON alerts("createdAt" DESC,_id DESC);
CREATE INDEX alert_open ON alerts("createdAt" DESC,_id DESC) WHERE NOT handled;
CREATE INDEX alert_order ON alerts("orderId") WHERE "orderId" IS NOT NULL;

CREATE TABLE areas (
  _id text PRIMARY KEY, name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('city','key','blocked')),
  polygon jsonb NOT NULL CHECK (jsonb_typeof(polygon) = 'array'),
  enabled boolean NOT NULL DEFAULT true,
  dispatch jsonb CHECK (dispatch IS NULL OR jsonb_typeof(dispatch) = 'object'),
  fare jsonb CHECK (fare IS NULL OR jsonb_typeof(fare) = 'object'),
  "createdAt" bigint NOT NULL
);
CREATE TABLE spots (
  _id text PRIMARY KEY, name text NOT NULL, location point NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pickup','hot')), enabled boolean NOT NULL DEFAULT true,
  "createdAt" bigint NOT NULL
);
CREATE INDEX spot_near ON spots USING gist(location) WHERE enabled;

CREATE TABLE announcements (
  _id text PRIMARY KEY, title text NOT NULL, content text NOT NULL CHECK (length(content) <= 500),
  audience text NOT NULL CHECK (audience IN ('all','passenger','driver')),
  "areaId" text REFERENCES areas(_id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true, "adminId" text NOT NULL REFERENCES admins(_id),
  "createdAt" bigint NOT NULL, "expiresAt" bigint
);
CREATE INDEX announcement_list ON announcements("createdAt" DESC,_id DESC);

-- Staff: configurable roles, account lifecycle and login history.
CREATE TABLE "staffRoles" (
  _id text PRIMARY KEY CHECK (_id ~ '^[a-z][a-z0-9_-]{1,30}$'), name text NOT NULL,
  permissions jsonb NOT NULL CHECK (jsonb_typeof(permissions) = 'array'),
  -- Area ids this role may see in orders and drivers. Empty means every area.
  scope jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(scope) = 'array'),
  builtin boolean NOT NULL DEFAULT false, "createdAt" bigint NOT NULL
);
ALTER TABLE admins DROP CONSTRAINT IF EXISTS "admins_staffRole_check";
ALTER TABLE admins
  ADD COLUMN "createdAt" bigint,
  ADD COLUMN "lastLoginAt" bigint,
  ADD COLUMN "failedLogins" integer NOT NULL DEFAULT 0,
  ADD COLUMN "lockedUntil" bigint,
  ADD COLUMN "mustChangePassword" boolean NOT NULL DEFAULT false;
CREATE TABLE "adminLogins" (
  _id text PRIMARY KEY, username text NOT NULL, "adminId" text REFERENCES admins(_id),
  ok boolean NOT NULL, "createdAt" bigint NOT NULL
);
CREATE INDEX login_list ON "adminLogins"("createdAt" DESC,_id DESC);

CREATE TABLE dictionary (
  _id text PRIMARY KEY, items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array')
);
CREATE TABLE "appVersions" (
  _id text PRIMARY KEY, version text NOT NULL, minimum text NOT NULL, notes text NOT NULL,
  "createdAt" bigint NOT NULL, "adminId" text REFERENCES admins(_id)
);
CREATE INDEX version_list ON "appVersions"("createdAt" DESC,_id DESC);
-- Phones and normalized plates that may not register again.
CREATE TABLE blacklist (
  _id text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('phone','plate')),
  reason text NOT NULL, "adminId" text REFERENCES admins(_id), "createdAt" bigint NOT NULL
);
-- Backups and restores requested in the console, carried out by scripts/maintenance-worker.cjs.
CREATE TABLE "maintenanceJobs" (
  _id text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('backup','restore')),
  status text NOT NULL CHECK (status IN ('requested','running','done','failed')),
  file text, note text, "adminId" text REFERENCES admins(_id),
  "createdAt" bigint NOT NULL, "finishedAt" bigint
);
CREATE INDEX job_list ON "maintenanceJobs"("createdAt" DESC,_id DESC);
-- Call records delivered by the masked-number provider.
CREATE TABLE recordings (
  _id text PRIMARY KEY, "orderId" text REFERENCES orders(_id) ON DELETE CASCADE,
  "callId" text NOT NULL UNIQUE, url text, seconds integer, "createdAt" bigint NOT NULL
);
CREATE INDEX recording_order ON recordings("orderId");
CREATE INDEX order_binding ON orders("privacyBinding") WHERE "privacyBinding" IS NOT NULL;

INSERT INTO "staffRoles" VALUES
 ('viewer','只读','["dashboard"]','[]',true,0),
 ('support','客服','["dashboard","feedback","orders","tickets","alerts","passengers"]','[]',true,0),
 ('operations','运营','["dashboard","feedback","orders","export","tickets","alerts","passengers","drivers","applications","dispatch","rules","areas","announcements"]','[]',true,0),
 ('owner','管理员','["dashboard","feedback","orders","export","tickets","alerts","passengers","drivers","applications","dispatch","rules","areas","announcements","settings","logs","staff","system","sensitive"]','[]',true,0);
ALTER TABLE admins ADD FOREIGN KEY ("staffRole") REFERENCES "staffRoles"(_id) ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE ON declines, ratings, tickets, alerts TO jdl_orders;
GRANT SELECT ON areas, spots, announcements, dictionary, "appVersions", blacklist TO jdl_orders;
GRANT SELECT ON recordings TO jdl_orders;

GRANT SELECT ON declines, ratings, recordings, blacklist TO jdl_admin;
GRANT INSERT, UPDATE ON recordings TO jdl_admin;
GRANT SELECT, INSERT, UPDATE ON tickets, alerts, areas, spots, announcements, dictionary,
  "appVersions", "maintenanceJobs", "staffRoles", "adminLogins" TO jdl_admin;
GRANT INSERT, DELETE ON blacklist TO jdl_admin;
GRANT DELETE ON areas, spots, "staffRoles" TO jdl_admin;
GRANT INSERT ON admins TO jdl_admin;
GRANT UPDATE (username, "passwordHash", status, "staffRole", "lastLoginAt", "failedLogins", "lockedUntil",
  "mustChangePassword", "createdAt") ON admins TO jdl_admin;
GRANT UPDATE (score, stats, "dispatchEnabled", "areaId", "faceCheck") ON drivers TO jdl_admin;
GRANT UPDATE (flagged, stats) ON users TO jdl_admin;
GRANT UPDATE (fault, "faultBy", fare, adjustments, "boardedAt", "completedAt", "assignedTo", "assignedUntil")
  ON orders TO jdl_admin;
GRANT UPDATE (dispatch, fare, hotline, faq) ON settings TO jdl_admin;
COMMIT;
