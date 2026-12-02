-- sla_policies.business_days was created as INTEGER[] (1-7) but every writer (sla-service, ticket-service and the
-- frontend) uses weekday names ('monday', ...). Inserting a policy with the documented defaults failed with
-- "invalid input syntax for type integer". Store weekday names.
CREATE OR REPLACE FUNCTION pg_temp.weekday_names(days INTEGER[]) RETURNS TEXT[] AS $$
    SELECT COALESCE(array_agg(CASE d WHEN 1 THEN 'monday' WHEN 2 THEN 'tuesday' WHEN 3 THEN 'wednesday'
                                     WHEN 4 THEN 'thursday' WHEN 5 THEN 'friday' WHEN 6 THEN 'saturday'
                                     WHEN 7 THEN 'sunday' WHEN 0 THEN 'sunday' END ORDER BY ord), ARRAY[]::TEXT[])
      FROM unnest(days) WITH ORDINALITY AS t(d, ord)
$$ LANGUAGE sql IMMUTABLE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'sla_policies'
                  AND column_name = 'business_days' AND udt_name = '_int4') THEN
        ALTER TABLE sla_policies ALTER COLUMN business_days DROP DEFAULT;
        ALTER TABLE sla_policies ALTER COLUMN business_days TYPE TEXT[] USING pg_temp.weekday_names(business_days);
        ALTER TABLE sla_policies ALTER COLUMN business_days SET DEFAULT ARRAY['monday','tuesday','wednesday','thursday','friday'];
    END IF;
END $$;
