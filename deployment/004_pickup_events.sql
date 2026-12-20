-- Pending calls already emit an order signal when their offer is removed.
-- Keep the same channel through arrival, boarding and cancellation.
BEGIN;
CREATE FUNCTION jdl.pickup_changed() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM pg_notify('jdl_changes', 'order:' || NEW._id);
  RETURN NULL;
END; $fn$;
CREATE TRIGGER pickup_events AFTER UPDATE OF status ON jdl.orders
  FOR EACH ROW WHEN (OLD.status IN ('accepted','arrived') AND NEW.status <> OLD.status)
  EXECUTE FUNCTION jdl.pickup_changed();
COMMIT;
