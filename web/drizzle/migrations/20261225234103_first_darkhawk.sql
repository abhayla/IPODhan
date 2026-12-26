CREATE TABLE "lock_guard_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"mode" varchar(7) DEFAULT 'log' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "lock_guard_settings_one_row" CHECK ("lock_guard_settings"."id"),
	CONSTRAINT "lock_guard_settings_mode_check" CHECK ("lock_guard_settings"."mode" IN ('log','enforce'))
);
--> statement-breakpoint
CREATE TABLE "locked_write_attempts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ipo_id" uuid NOT NULL,
	"table_name" varchar(400) NOT NULL,
	"field_name" varchar(100) NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"mode" varchar(7) NOT NULL,
	"program" text,
	"db_user" text,
	"statement" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_locked_write_attempts_created" ON "locked_write_attempts" USING btree ("created_at");--> statement-breakpoint
INSERT INTO lock_guard_settings (id, mode) VALUES (true, 'log') ON CONFLICT (id) DO NOTHING;--> statement-breakpoint
-- The guard on admin-locked values. A lock is a field_protection_metadata row; row tables are held
-- under '<table>:<rowKey>' (TG_ARGV[0] names the key column). The admin save marks its own
-- transaction (admin-txn-mark.ts). SECURITY DEFINER so it works under the W12 gate role too.
CREATE OR REPLACE FUNCTION admin_lock_guard() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o jsonb;
  n jsonb;
  v_ipo uuid;
  v_hold text := TG_TABLE_NAME;
  v_mode text;
  v_col text;
  r record;
  keep jsonb := '{}'::jsonb;
BEGIN
  IF current_setting('ipodhan.admin_txn', true) = txid_current()::text THEN
    RETURN NEW;
  END IF;
  o := to_jsonb(OLD);
  v_ipo := (o ->> (CASE WHEN TG_TABLE_NAME = 'ipos' THEN 'id' ELSE 'ipo_id' END))::uuid;
  IF TG_NARGS > 0 THEN
    v_hold := TG_TABLE_NAME || ':' || (o ->> TG_ARGV[0]);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM field_protection_metadata
                  WHERE ipo_id = v_ipo AND table_name = v_hold AND is_protected) THEN
    RETURN NEW;
  END IF;
  n := to_jsonb(NEW);
  BEGIN
    SELECT mode INTO v_mode FROM lock_guard_settings;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'admin_lock_guard: mode not read, using log: %', SQLERRM;
  END;
  v_mode := COALESCE(v_mode, 'log');
  FOR r IN SELECT field_name FROM field_protection_metadata
            WHERE ipo_id = v_ipo AND table_name = v_hold AND is_protected LOOP
    -- A field name is the column name in camelCase.
    SELECT k INTO v_col FROM jsonb_object_keys(o) AS k WHERE replace(k, '_', '') = lower(r.field_name);
    CONTINUE WHEN v_col IS NULL
      OR v_col IN ('id', 'ipo_id', 'created_at', 'updated_at', 'last_updated')
      OR (o -> v_col) IS NOT DISTINCT FROM (n -> v_col);
    BEGIN
      INSERT INTO locked_write_attempts
        (ipo_id, table_name, field_name, old_value, new_value, mode, program, db_user, statement)
      VALUES (v_ipo, v_hold, r.field_name, o -> v_col, n -> v_col, v_mode,
              current_setting('application_name', true), session_user, left(current_query(), 500));
    EXCEPTION WHEN OTHERS THEN
      -- A broken log must never stop a save.
      RAISE WARNING 'admin_lock_guard: attempt not recorded for %.%: %', v_hold, r.field_name, SQLERRM;
    END;
    IF v_mode = 'enforce' THEN
      keep := keep || jsonb_build_object(v_col, o -> v_col);
    END IF;
  END LOOP;
  IF keep <> '{}'::jsonb THEN
    NEW := jsonb_populate_record(NEW, keep);
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
-- The triggers need TRIGGER rights on all nine tables. Without them the guard is skipped with a
-- warning (the deploy goes on); after a grant, run: SELECT install_admin_lock_guard();
CREATE OR REPLACE FUNCTION install_admin_lock_guard() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  missing text;
  t record;
BEGIN
  SELECT string_agg(x.tbl, ', ') INTO missing
    FROM (VALUES ('ipos'), ('ipo_details'), ('financial_data'), ('listing_performance'), ('ipo_financials'),
                 ('ipo_scores'), ('documents'), ('peer_companies'), ('ipo_valuation')) AS x(tbl)
   WHERE NOT has_table_privilege(current_user, x.tbl, 'TRIGGER');
  IF missing IS NOT NULL THEN
    RAISE WARNING 'admin_lock_guard NOT INSTALLED: % has no TRIGGER right on %', current_user, missing;
    RETURN 'skipped: no TRIGGER right on ' || missing;
  END IF;
  FOR t IN SELECT * FROM (VALUES ('ipos', ''), ('ipo_details', ''), ('financial_data', ''), ('listing_performance', ''),
                                 ('ipo_financials', ''), ('ipo_scores', ''), ('documents', 'id'),
                                 ('peer_companies', 'normalized_name'), ('ipo_valuation', 'pricing_event')) AS v(tbl, key)
  LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION admin_lock_guard(%s)',
                   t.tbl, CASE WHEN t.key = '' THEN '' ELSE quote_literal(t.key) END);
  END LOOP;
  RETURN 'installed';
END
$$;--> statement-breakpoint
SELECT install_admin_lock_guard();--> statement-breakpoint
-- What was already different when the guard arrived: each locked field whose stored value is not the
-- value the admin last saved (audit_logs). Listed as mode 'drift' (old = admin's, new = stored).
-- Nothing is changed. Safe to run again by hand: SELECT admin_lock_drift();
CREATE OR REPLACE FUNCTION admin_lock_drift() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v jsonb;
  v_table text;
  v_key_col text;
  v_col text;
  v_now text;
  same boolean;
  found integer := 0;
BEGIN
  FOR r IN
    SELECT DISTINCT ON (p.ipo_id, p.table_name, p.field_name)
           p.ipo_id, p.table_name AS hold, p.field_name, a.new_value AS admin_value
      FROM field_protection_metadata p
      JOIN audit_logs a ON a.ipo_id = p.ipo_id AND a.action_type = 'Field Updated' AND a.success
       AND a.field_name = p.field_name
       AND p.table_name = a.table_name || COALESCE(':' || (a.details ->> 'rowKey'), '')
     WHERE p.is_protected
     ORDER BY p.ipo_id, p.table_name, p.field_name, a.created_at DESC
  LOOP
    v_table := split_part(r.hold, ':', 1);
    CONTINUE WHEN v_table NOT IN ('ipos', 'ipo_details', 'financial_data', 'listing_performance', 'ipo_financials',
                                  'ipo_scores', 'documents', 'peer_companies', 'ipo_valuation');
    v_key_col := CASE v_table WHEN 'documents' THEN 'id' WHEN 'peer_companies' THEN 'normalized_name'
                              WHEN 'ipo_valuation' THEN 'pricing_event' END;
    EXECUTE format('SELECT to_jsonb(t) FROM %I t WHERE %I = $1', v_table, CASE WHEN v_table = 'ipos' THEN 'id' ELSE 'ipo_id' END)
      || CASE WHEN v_key_col IS NULL THEN '' ELSE format(' AND %I::text = $2', v_key_col) END || ' LIMIT 1'
      INTO v USING r.ipo_id, substr(r.hold, length(v_table) + 2);
    CONTINUE WHEN v IS NULL;
    SELECT k INTO v_col FROM jsonb_object_keys(v) AS k WHERE replace(k, '_', '') = lower(r.field_name);
    CONTINUE WHEN v_col IS NULL;
    v_now := v ->> v_col;
    same := v_now IS NOT DISTINCT FROM r.admin_value
         OR regexp_replace(v_now, '(\.0+)?Z?$', '') = regexp_replace(r.admin_value, '(\.0+)?Z?$', '');
    IF NOT COALESCE(same, false) THEN
      BEGIN
        same := v_now::jsonb = r.admin_value::jsonb;
      EXCEPTION WHEN OTHERS THEN
        same := false;
      END;
    END IF;
    IF NOT COALESCE(same, false) THEN
      INSERT INTO locked_write_attempts (ipo_id, table_name, field_name, old_value, new_value, mode, program, db_user)
      VALUES (r.ipo_id, r.hold, r.field_name, to_jsonb(r.admin_value), v -> v_col, 'drift', 'install check', session_user);
      found := found + 1;
    END IF;
  END LOOP;
  RETURN found;
END
$$;--> statement-breakpoint
SELECT admin_lock_drift();
