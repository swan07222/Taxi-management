-- Provision the three non-owner roles first. Use separate roles for each environment.
BEGIN;
GRANT USAGE ON SCHEMA jdl TO jdl_orders, jdl_admin;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA jdl TO jdl_orders, jdl_admin;
GRANT SELECT ON jdl.settings TO jdl_orders;
GRANT SELECT, INSERT, UPDATE, DELETE ON jdl.users, jdl.drivers, jdl.orders,
  jdl.offers, jdl."driverPresence", jdl."smsCodes", jdl."smsPhones", jdl.feedback TO jdl_orders;

GRANT SELECT ON jdl.admins, jdl.users, jdl.drivers, jdl.orders,
  jdl."driverPresence", jdl.feedback, jdl.settings, jdl."adminLogs" TO jdl_admin;
-- SELECT FOR UPDATE rechecks the staff session in the mutation transaction.
GRANT UPDATE ("sessionVersion") ON jdl.admins TO jdl_admin;
GRANT UPDATE (status, role, "driverId", "activeOrderId") ON jdl.users TO jdl_admin;
GRANT UPDATE (status, online, "activeOrderId", name, plate, "vehicleModel", reason, "reviewedAt")
  ON jdl.drivers TO jdl_admin;
GRANT UPDATE (status, "cancelBy", reason, "cancelledAt", "notifyPending") ON jdl.orders TO jdl_admin;
GRANT UPDATE (plate, "activeOrderId"), DELETE ON jdl."driverPresence" TO jdl_admin;
GRANT UPDATE (handled) ON jdl.feedback TO jdl_admin;
GRANT INSERT, UPDATE ON jdl.settings TO jdl_admin;
GRANT INSERT ON jdl."adminLogs" TO jdl_admin;
-- jdl_live uses LISTEN and has no application table privileges.
REVOKE ALL ON SCHEMA jdl FROM PUBLIC, jdl_live;
COMMIT;
