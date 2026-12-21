-- Production spatial index. Install PostGIS in public before running with a non-superuser.
BEGIN;
CREATE EXTENSION IF NOT EXISTS postgis WITH SCHEMA public;
-- Preserve the app's GCJ-02 coordinates on both sides of the search. This is
-- an angular candidate filter, not a conversion of GCJ-02 into WGS-84.
CREATE FUNCTION jdl.search_point(p point) RETURNS public.geography
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT public.ST_SetSRID(public.ST_MakePoint(p[0],p[1]),4326)::public.geography
$$;
CREATE INDEX presence_postgis ON jdl."driverPresence" USING gist(jdl.search_point(location));
CREATE INDEX pickup_postgis ON jdl.orders USING gist(jdl.search_point(pickup)) WHERE status='pending';
COMMIT;
