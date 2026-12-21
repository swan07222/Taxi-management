-- Apply once to a new PostgreSQL database. Times are Unix milliseconds.
BEGIN;
CREATE SCHEMA jdl;
SET LOCAL search_path = jdl, pg_catalog;

CREATE TABLE users (
  _id text PRIMARY KEY,
  role text NOT NULL DEFAULT 'passenger' CHECK (role IN ('passenger','driver')),
  status text NOT NULL CHECK (status IN ('active','blocked','deleting')),
  phone text CHECK(phone IS NULL OR phone <> ''), "sharedPhone" boolean NOT NULL DEFAULT false,
  "driverId" text, "applicationId" text, "activeOrderId" text,
  "createdAt" bigint NOT NULL, "acceptedAt" bigint, "termsVersion" text,
  "deletedAt" bigint, blocked boolean, token text,
  calls bigint[], cancels bigint[], "feedbackTimes" bigint[],
  requests jsonb CHECK (jsonb_typeof(requests) = 'array'),
  "lastRequestId" text, "lastOrderId" text
);
CREATE UNIQUE INDEX users_phone ON users(phone) WHERE NOT "sharedPhone" AND phone IS NOT NULL;
CREATE INDEX users_lookup_phone ON users(phone) WHERE phone IS NOT NULL;
CREATE INDEX users_list ON users(role,"createdAt" DESC,_id DESC);
CREATE INDEX deleting ON users(status) WHERE status='deleting';

CREATE TABLE drivers (
  _id text PRIMARY KEY, "boundOpenid" text UNIQUE REFERENCES users(_id),
  phone text UNIQUE NOT NULL, name text NOT NULL, plate text NOT NULL, "vehicleModel" text NOT NULL,
  status text NOT NULL CHECK(status IN ('pending','rejected','disabled','active','deleted')),
  "activeOrderId" text, online boolean NOT NULL DEFAULT false,
  "createdAt" bigint NOT NULL,"submittedAt" bigint,"reviewedAt" bigint,"deletedAt" bigint,reason text
);
CREATE INDEX driver_list ON drivers(status,"createdAt" DESC,_id DESC);
CREATE INDEX driver_all ON drivers("createdAt" DESC,_id DESC);
ALTER TABLE users ADD FOREIGN KEY ("driverId") REFERENCES drivers(_id) DEFERRABLE INITIALLY DEFERRED,
  ADD FOREIGN KEY ("applicationId") REFERENCES drivers(_id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE orders (
  _id text PRIMARY KEY, "passengerOpenid" text REFERENCES users(_id),
  "passengerPhone" text, "driverId" text REFERENCES drivers(_id),
  status text NOT NULL CHECK(status IN ('pending','accepted','arrived','completed','cancelled','expired')),
  pickup point NOT NULL, "pickupAddress" text NOT NULL,
  destination point, "destinationAddress" text,
  "createdAt" bigint NOT NULL, "expiresAt" bigint NOT NULL, "acceptedAt" bigint,
  "arrivedAt" bigint, "completedAt" bigint, "cancelledAt" bigint, "expiredAt" bigint,
  "cancelBy" text, reason text, subscribed boolean DEFAULT false,
  "notifyPending" boolean DEFAULT false, "notifyAt" bigint, "notifyAttempts" integer, "notifySent" boolean,
  CHECK(status NOT IN ('accepted','arrived','completed') OR "driverId" IS NOT NULL),
  CHECK(status NOT IN ('pending','accepted','arrived') OR "passengerOpenid" IS NOT NULL)
);
CREATE UNIQUE INDEX one_passenger_booking ON orders("passengerOpenid") WHERE status IN ('pending','accepted','arrived');
CREATE UNIQUE INDEX one_driver_booking ON orders("driverId") WHERE status IN ('accepted','arrived');
ALTER TABLE users ADD FOREIGN KEY ("activeOrderId") REFERENCES orders(_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE drivers ADD FOREIGN KEY ("activeOrderId") REFERENCES orders(_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX offers_near ON orders USING gist(pickup) WHERE status='pending';
CREATE INDEX order_expiry ON orders("expiresAt") WHERE status='pending';
CREATE INDEX order_notify ON orders("notifyAt") WHERE "notifyPending";
CREATE INDEX order_history ON orders("passengerOpenid","createdAt" DESC,_id DESC);
CREATE INDEX order_driver ON orders("driverId","createdAt" DESC,_id DESC);
CREATE INDEX order_phone ON orders("passengerPhone","createdAt" DESC,_id DESC);
CREATE INDEX order_list ON orders("createdAt" DESC,_id DESC);
CREATE INDEX order_status ON orders(status,"createdAt" DESC,_id DESC);
CREATE INDEX driver_today ON orders("driverId","completedAt") WHERE status='completed';
CREATE INDEX pickup_review ON orders("acceptedAt") WHERE status='accepted';
CREATE INDEX waiting_review ON orders("arrivedAt") WHERE status='arrived';
CREATE INDEX completed_today ON orders("completedAt");
CREATE INDEX expired_today ON orders("expiredAt");

CREATE TABLE offers (
  _id text PRIMARY KEY REFERENCES orders(_id) ON DELETE CASCADE,
  cell text NOT NULL, "createdAt" bigint NOT NULL,"expiresAt" bigint NOT NULL
);
-- Only emit wakeups on commit. The relay never sends row contents to clients.
CREATE FUNCTION offer_changed() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN
    PERFORM pg_notify('jdl_changes','cell:'||OLD.cell);
    PERFORM pg_notify('jdl_changes','order:'||OLD._id);
  ELSE
    PERFORM pg_notify('jdl_changes','cell:'||NEW.cell);
  END IF;
  RETURN NULL;
END; $fn$;
CREATE TRIGGER offer_events AFTER INSERT OR DELETE ON offers FOR EACH ROW EXECUTE FUNCTION offer_changed();

CREATE TABLE "driverPresence" (
  _id text PRIMARY KEY REFERENCES drivers(_id) ON DELETE CASCADE,
  "activeOrderId" text REFERENCES orders(_id), status text NOT NULL,
  online boolean NOT NULL, plate text NOT NULL, location point NOT NULL,
  "lastSeenAt" bigint NOT NULL, "locationUpdatedAt" bigint NOT NULL
);
CREATE INDEX presence_near ON "driverPresence" USING gist(location);
CREATE INDEX presence_seen ON "driverPresence"("lastSeenAt" DESC);
CREATE TABLE "smsCodes" (
  _id text PRIMARY KEY, phone text, hash text, challenge text, tries integer,
  "sentAt" bigint NOT NULL, "expiresAt" bigint, day bigint NOT NULL, count integer NOT NULL
);
CREATE TABLE "smsPhones" (
  _id text PRIMARY KEY, "boundTo" text REFERENCES users(_id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  day bigint NOT NULL, count integer NOT NULL
);
CREATE TABLE admins (
  _id text PRIMARY KEY, username text NOT NULL UNIQUE, "passwordHash" text NOT NULL,
  status text NOT NULL DEFAULT 'active', "sessionVersion" integer NOT NULL DEFAULT 0,
  "canResolveOrders" boolean NOT NULL DEFAULT false
);
CREATE TABLE "adminLogs" (
  _id text PRIMARY KEY, "adminId" text NOT NULL REFERENCES admins(_id), action text NOT NULL,
  target text, detail text, "createdAt" bigint NOT NULL
);
CREATE INDEX audit_list ON "adminLogs"("createdAt" DESC,_id DESC);
CREATE TABLE feedback (
  _id text PRIMARY KEY, openid text REFERENCES users(_id) ON DELETE SET NULL,
  content text NOT NULL,"createdAt" bigint NOT NULL,handled boolean NOT NULL DEFAULT false
);
CREATE INDEX feedback_user ON feedback(openid);
CREATE INDEX feedback_list ON feedback("createdAt" DESC,_id DESC);
CREATE TABLE settings (
  _id text PRIMARY KEY, "radiusMeters" integer NOT NULL CHECK ("radiusMeters" BETWEEN 1 AND 2500),
  "orderTimeoutSeconds" integer NOT NULL CHECK ("orderTimeoutSeconds">0),
  "serviceCity" text NOT NULL,announcement text NOT NULL
);
INSERT INTO settings VALUES ('default',2500,300,'','');

-- GCJ-02 degrees, longitude first. Same 6371 km sphere as dispatch.ts.
CREATE FUNCTION metres(a point,b point) RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT 12742000 * asin(sqrt(least(1.0,
    sin(radians(a[1]-b[1])/2)^2 + cos(radians(a[1]))*cos(radians(b[1]))*sin(radians(a[0]-b[0])/2)^2
  )))
$$;
COMMIT;
