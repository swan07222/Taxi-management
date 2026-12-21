-- Read-only restore and cutover check. Every count should be zero in a consistent snapshot.
WITH active AS MATERIALIZED (
  SELECT _id, "passengerOpenid", "driverId", status
  FROM jdl.orders WHERE status IN ('pending','accepted','arrived','riding')
)
SELECT
  (SELECT count(*)::int FROM active a
    LEFT JOIN jdl.users u ON u._id=a."passengerOpenid"
    WHERE u."activeOrderId" IS DISTINCT FROM a._id) AS missing_passenger,
  (SELECT count(*)::int FROM jdl.users u
    LEFT JOIN active a ON a._id=u."activeOrderId"
    WHERE u."activeOrderId" IS NOT NULL
      AND a."passengerOpenid" IS DISTINCT FROM u._id) AS stranded_passenger,
  (SELECT count(*)::int FROM active a
    LEFT JOIN jdl.drivers d ON d._id=a."driverId"
    WHERE (a.status='pending' AND a."driverId" IS NOT NULL)
       OR (a.status IN ('accepted','arrived','riding') AND d."activeOrderId" IS DISTINCT FROM a._id)) AS missing_driver,
  (SELECT count(*)::int FROM jdl.drivers d
    LEFT JOIN active a ON a._id=d."activeOrderId"
    WHERE d."activeOrderId" IS NOT NULL
      AND a."driverId" IS DISTINCT FROM d._id) AS stranded_driver,
  (SELECT count(*)::int FROM jdl."driverPresence" p
    JOIN jdl.drivers d ON d._id=p._id
    WHERE d."activeOrderId" IS DISTINCT FROM p."activeOrderId") AS inconsistent_presence,
  (SELECT count(*)::int FROM (SELECT _id FROM active WHERE status='pending') a
    FULL JOIN jdl.offers f ON f._id=a._id WHERE a._id IS NULL OR f._id IS NULL) AS inconsistent_offers;
