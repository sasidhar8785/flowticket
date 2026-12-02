-- Convert the "timestamp without time zone" columns that services created at run time (or that older databases still
-- carry) to timestamptz. Migration 250 did this for every table that existed then; tables a service creates on first start
-- (configuration cache, documentation changes, archived tenants, workflow history ...) came later and, in databases
-- created by earlier versions of those services, are still naive.
--
-- A naive value is read by node-postgres in the *Node process* time zone but written by NOW() in the *database session*
-- time zone: on a machine that is not on UTC (IST, CET, PST ...) times showed up hours off. The services now declare
-- TIMESTAMPTZ themselves; this migration fixes the tables that already exist. Existing values are interpreted in the time
-- zone of this migration session (the zone NOW() used when they were written). Safe to re-run: it only touches columns
-- that are still naive, and skips (with a NOTICE) any that cannot be altered.
DO $$
DECLARE
    col RECORD;
    dep RECORD;
    converted INTEGER := 0;
    skipped INTEGER := 0;
    view_defs TEXT[];
    view_names TEXT[];
    i INTEGER;
BEGIN
    FOR col IN
        SELECT c.table_name, c.column_name
          FROM information_schema.columns c
          JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
         WHERE c.table_schema = 'public'
           AND t.table_type = 'BASE TABLE'
           AND c.data_type = 'timestamp without time zone'
           AND c.table_name <> 'migration_history'
         ORDER BY c.table_name, c.ordinal_position
    LOOP
        BEGIN
            EXECUTE format(
                'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE current_setting(%L)',
                col.table_name, col.column_name, col.column_name, 'TimeZone');
            converted := converted + 1;
        EXCEPTION WHEN feature_not_supported THEN
            -- "cannot alter type of a column used by a view or rule": rebuild the dependent views around the ALTER
            view_defs := ARRAY[]::TEXT[];
            view_names := ARRAY[]::TEXT[];
            FOR dep IN
                SELECT DISTINCT v.relname AS view_name, pg_get_viewdef(v.oid, true) AS def
                  FROM pg_depend d
                  JOIN pg_rewrite r ON r.oid = d.objid
                  JOIN pg_class v ON v.oid = r.ev_class AND v.relkind = 'v' AND v.oid <> d.refobjid
                  JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
                 WHERE d.refobjid = format('public.%I', col.table_name)::regclass
                   AND a.attname = col.column_name
            LOOP
                view_names := view_names || dep.view_name::TEXT;
                view_defs := view_defs || dep.def;
            END LOOP;
            BEGIN
                FOR i IN 1 .. COALESCE(array_length(view_names, 1), 0) LOOP
                    EXECUTE format('DROP VIEW %I', view_names[i]);
                END LOOP;
                EXECUTE format(
                    'ALTER TABLE %I ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE current_setting(%L)',
                    col.table_name, col.column_name, col.column_name, 'TimeZone');
                FOR i IN 1 .. COALESCE(array_length(view_names, 1), 0) LOOP
                    EXECUTE format('CREATE VIEW %I AS %s', view_names[i], view_defs[i]);
                END LOOP;
                converted := converted + 1;
            EXCEPTION WHEN OTHERS THEN
                skipped := skipped + 1;
                RAISE NOTICE 'timestamptz: skipped %.% (%)', col.table_name, col.column_name, SQLERRM;
            END;
        WHEN OTHERS THEN
            skipped := skipped + 1;
            RAISE NOTICE 'timestamptz: skipped %.% (%)', col.table_name, col.column_name, SQLERRM;
        END;
    END LOOP;
    RAISE NOTICE 'timestamptz: converted % column(s), skipped %', converted, skipped;
END $$;
