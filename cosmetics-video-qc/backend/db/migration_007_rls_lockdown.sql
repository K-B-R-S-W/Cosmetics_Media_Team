BEGIN;

DO $lockdown$
DECLARE
    obj RECORD;
    owner_name TEXT;
BEGIN
    FOR obj IN SELECT schemaname, tablename FROM pg_tables WHERE schemaname = 'public' LOOP
        EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', obj.schemaname, obj.tablename);
    END LOOP;

    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
    GRANT USAGE ON SCHEMA public TO service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

    FOR owner_name IN
        SELECT DISTINCT pg_get_userbyid(c.relowner)
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
        UNION
        SELECT DISTINCT pg_get_userbyid(p.proowner)
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
        UNION
        SELECT DISTINCT pg_get_userbyid(d.defaclrole)
        FROM pg_default_acl d JOIN pg_namespace n ON n.oid = d.defaclnamespace
        WHERE n.nspname = 'public'
        UNION
        SELECT current_user
    LOOP
        IF pg_has_role(current_user, owner_name, 'MEMBER') THEN
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON TABLES TO service_role', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role', owner_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role', owner_name);
        END IF;
    END LOOP;
END
$lockdown$;

CREATE TABLE public.__rls_lockdown_probe (id INTEGER PRIMARY KEY);

DO $verify$
BEGIN
    IF has_table_privilege('anon', 'public.__rls_lockdown_probe', 'SELECT')
       OR has_table_privilege('authenticated', 'public.__rls_lockdown_probe', 'SELECT') THEN
        RAISE EXCEPTION 'RLS lockdown verification failed: client role inherited table access';
    END IF;
    IF NOT has_table_privilege('service_role', 'public.__rls_lockdown_probe', 'SELECT,INSERT,UPDATE,DELETE') THEN
        RAISE EXCEPTION 'RLS lockdown verification failed: service_role lacks table access';
    END IF;
END
$verify$;

DROP TABLE public.__rls_lockdown_probe;
COMMIT;
