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
  SELECT mode INTO v_mode FROM lock_guard_settings;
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
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON ipos FOR EACH ROW EXECUTE FUNCTION admin_lock_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON ipo_details FOR EACH ROW EXECUTE FUNCTION admin_lock_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON financial_data FOR EACH ROW EXECUTE FUNCTION admin_lock_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON listing_performance FOR EACH ROW EXECUTE FUNCTION admin_lock_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON ipo_financials FOR EACH ROW EXECUTE FUNCTION admin_lock_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON ipo_scores FOR EACH ROW EXECUTE FUNCTION admin_lock_guard();--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION admin_lock_guard('id');--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON peer_companies FOR EACH ROW EXECUTE FUNCTION admin_lock_guard('normalized_name');--> statement-breakpoint
CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON ipo_valuation FOR EACH ROW EXECUTE FUNCTION admin_lock_guard('pricing_event');
