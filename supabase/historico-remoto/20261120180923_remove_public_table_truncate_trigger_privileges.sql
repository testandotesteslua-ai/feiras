DO $$
DECLARE t record;
BEGIN
 FOR t IN SELECT c.oid::regclass AS tbl FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') LOOP
  EXECUTE format('REVOKE TRUNCATE, TRIGGER ON TABLE %s FROM PUBLIC, anon, authenticated',t.tbl);
 END LOOP;
END $$;
