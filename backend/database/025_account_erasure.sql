-- Run as the schema owner after 024 and before the matching orders function. Additive: older services
-- are unaffected.
BEGIN;
-- The orders timer now drops finished lookup windows. Earlier rows are keyed by the caller's openid
-- and only ever cover one minute, so none of them is needed.
GRANT DELETE ON jdl."rateLimits" TO jdl_orders;
DELETE FROM jdl."rateLimits";
-- Drivers who deleted their account before posts were erased with it.
UPDATE jdl."feedPosts" p SET status = 'withdrawn', content = '已注销', reason = ''
  FROM jdl.drivers d WHERE d._id = p."driverId" AND d.status = 'deleted';
COMMIT;
