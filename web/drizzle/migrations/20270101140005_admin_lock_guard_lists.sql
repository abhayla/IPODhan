-- Requirement 8.5: the guard also records writes that an UPDATE of a single value never sees:
--   * a list an admin holds (field_protection_metadata '<table>', '*') inserted into, deleted from,
--     updated or truncated;
--   * a held value of a guarded table deleted and inserted again.
-- LOG ONLY: these triggers never refuse or change a write, whatever lock_guard_settings.mode says, so
-- every record they write carries mode 'log'. The admin save is exempt by the same transaction mark.
CREATE OR REPLACE FUNCTION admin_lock_record(p_ipo uuid, p_hold text, p_field text, p_old jsonb, p_new jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO locked_write_attempts
    (ipo_id, table_name, field_name, old_value, new_value, mode, program, db_user, statement)
  VALUES (p_ipo, p_hold, p_field, p_old, p_new, 'log',
          current_setting('application_name', true), session_user, left(current_query(), 500));
EXCEPTION WHEN OTHERS THEN
  -- A broken log must never stop a save.
  RAISE WARNING 'admin_lock_guard: attempt not recorded for %.%: %', p_hold, p_field, SQLERRM;
END
$$;--> statement-breakpoint
-- Only the guard's own functions (which run as their owner) write a record through this.
REVOKE EXECUTE ON FUNCTION admin_lock_record(uuid, text, text, jsonb, jsonb) FROM PUBLIC;--> statement-breakpoint
-- TG_ARGV[0]: the row-key column of a row table, or ''. TG_ARGV[1]: 'list' on a list table.
CREATE OR REPLACE FUNCTION admin_lock_guard_rows() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o jsonb;
  n jsonb;
  side jsonb;
  v_ipo uuid;
  v_hold text;
  v_col text;
  v_old jsonb;
  v_new jsonb;
  v_same boolean;
  s record;
  r record;
BEGIN
  IF current_setting('ipodhan.admin_txn', true) IS DISTINCT FROM txid_current()::text THEN
    IF TG_OP <> 'INSERT' THEN o := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN n := to_jsonb(NEW); END IF;

    IF TG_ARGV[1] = 'list' THEN
      -- What of a row belongs to the list. The anchor row holds the list in one column; its bid date
      -- and totals are outside the hold (OD-117).
      IF TG_TABLE_NAME = 'anchor_investors' THEN
        v_old := NULLIF(NULLIF(o -> 'investor_list', 'null'::jsonb), '[]'::jsonb);
        v_new := NULLIF(NULLIF(n -> 'investor_list', 'null'::jsonb), '[]'::jsonb);
      ELSE
        v_old := o - ARRAY['id', 'created_at', 'updated_at', 'last_updated'];
        v_new := n - ARRAY['id', 'created_at', 'updated_at', 'last_updated'];
      END IF;
      FOR s IN
        WITH sides AS (
          -- An update inside one IPO: only the columns that changed.
          SELECT (n ->> 'ipo_id')::uuid AS ipo,
                 CASE WHEN TG_TABLE_NAME = 'anchor_investors' THEN to_jsonb(left(v_old::text, 300))
                      ELSE (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(v_old) e WHERE e.value IS DISTINCT FROM v_new -> e.key) END AS was,
                 CASE WHEN TG_TABLE_NAME = 'anchor_investors' THEN to_jsonb(left(v_new::text, 300))
                      ELSE (SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(v_new) e WHERE e.value IS DISTINCT FROM v_old -> e.key) END AS now
           WHERE TG_OP = 'UPDATE' AND o ->> 'ipo_id' = n ->> 'ipo_id' AND v_old IS DISTINCT FROM v_new
          UNION ALL
          -- A row leaving an IPO (delete, or moved to another one).
          SELECT (o ->> 'ipo_id')::uuid, to_jsonb(left(COALESCE(o ->> 'name', o ->> 'company_name', o ->> 'heading',
                   (o ->> 'fiscal_year') || ' ' || (o ->> 'basis'), v_old::text), 300)), NULL::jsonb
           WHERE v_old IS NOT NULL AND (TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND o ->> 'ipo_id' <> n ->> 'ipo_id'))
          UNION ALL
          SELECT (n ->> 'ipo_id')::uuid, NULL::jsonb, to_jsonb(left(COALESCE(n ->> 'name', n ->> 'company_name', n ->> 'heading',
                   (n ->> 'fiscal_year') || ' ' || (n ->> 'basis'), v_new::text), 300))
           WHERE v_new IS NOT NULL AND (TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND o ->> 'ipo_id' <> n ->> 'ipo_id'))
        )
        SELECT * FROM sides
      LOOP
        IF EXISTS (SELECT 1 FROM field_protection_metadata
                    WHERE ipo_id = s.ipo AND table_name = TG_TABLE_NAME AND field_name = '*' AND is_protected) THEN
          PERFORM admin_lock_record(s.ipo, TG_TABLE_NAME, '*', s.was, s.now);
        END IF;
      END LOOP;
    END IF;

    -- Held values of a guarded table: updates are admin_lock_guard's; here the row leaving or arriving.
    IF TG_OP <> 'UPDATE' THEN
      side := COALESCE(o, n);
      v_ipo := (side ->> (CASE WHEN TG_TABLE_NAME = 'ipos' THEN 'id' ELSE 'ipo_id' END))::uuid;
      v_hold := TG_TABLE_NAME || CASE WHEN TG_ARGV[0] = '' THEN '' ELSE ':' || COALESCE(side ->> TG_ARGV[0], '') END;
      FOR r IN SELECT field_name FROM field_protection_metadata
                WHERE ipo_id = v_ipo AND table_name = v_hold AND is_protected AND field_name <> '*' LOOP
        SELECT k INTO v_col FROM jsonb_object_keys(side) AS k WHERE replace(k, '_', '') = lower(r.field_name);
        CONTINUE WHEN v_col IS NULL
          OR v_col IN ('id', 'ipo_id', 'created_at', 'updated_at', 'last_updated')
          OR side -> v_col = 'null'::jsonb;
        IF TG_OP = 'INSERT' THEN
          -- A rewrite that puts the same value back in one transaction changed nothing, as with an
          -- update to the same value: drop the delete's record (created_at is the transaction's time).
          v_same := false;
          BEGIN
            DELETE FROM locked_write_attempts
             WHERE ipo_id = v_ipo AND table_name = v_hold AND field_name = r.field_name
               AND created_at = now()::timestamp AND new_value IS NULL AND old_value = n -> v_col;
            v_same := FOUND;
          EXCEPTION WHEN OTHERS THEN
            -- A broken log must never stop a save.
            RAISE WARNING 'admin_lock_guard: record not checked for %.%: %', v_hold, r.field_name, SQLERRM;
          END;
          CONTINUE WHEN v_same;
        END IF;
        PERFORM admin_lock_record(v_ipo, v_hold, r.field_name, o -> v_col, n -> v_col);
      END LOOP;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
-- TRUNCATE fires no row trigger: one record per hold whose rows are about to go.
CREATE OR REPLACE FUNCTION admin_lock_guard_truncate() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p record;
  v_rows bigint;
BEGIN
  IF current_setting('ipodhan.admin_txn', true) IS DISTINCT FROM txid_current()::text THEN
    FOR p IN SELECT ipo_id, table_name, field_name FROM field_protection_metadata
              WHERE is_protected AND split_part(table_name, ':', 1) = TG_TABLE_NAME
              ORDER BY ipo_id, table_name, field_name LOOP
      BEGIN
        EXECUTE format('SELECT count(*) FROM %I WHERE %I = $1', TG_TABLE_NAME,
                       CASE WHEN TG_TABLE_NAME = 'ipos' THEN 'id' ELSE 'ipo_id' END)
          || CASE WHEN TG_ARGV[0] = '' OR position(':' IN p.table_name) = 0 THEN ''
                  ELSE format(' AND %I::text = $2', TG_ARGV[0]) END
          INTO v_rows USING p.ipo_id, substr(p.table_name, length(TG_TABLE_NAME) + 2);
        IF v_rows > 0 THEN
          PERFORM admin_lock_record(p.ipo_id, p.table_name, p.field_name, to_jsonb(v_rows || ' row(s)'), NULL);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'admin_lock_guard: truncate not recorded for %.%: %', p.table_name, p.field_name, SQLERRM;
      END;
    END LOOP;
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
-- The one installer: the nine tables' update guard (unchanged) plus the row, delete and truncate
-- triggers on those nine and the five other list tables. All or nothing, as before.
CREATE OR REPLACE FUNCTION install_admin_lock_guard() RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  missing text;
  t record;
BEGIN
  SELECT string_agg(x.tbl, ', ') INTO missing
    FROM (VALUES ('ipos'), ('ipo_details'), ('financial_data'), ('listing_performance'), ('ipo_financials'),
                 ('ipo_scores'), ('documents'), ('peer_companies'), ('ipo_valuation'), ('promoters'),
                 ('anchor_investors'), ('ipo_intermediaries'), ('financial_statements'), ('ipo_risk_factors')) AS x(tbl)
   WHERE NOT has_table_privilege(current_user, x.tbl, 'TRIGGER');
  IF missing IS NOT NULL THEN
    RAISE WARNING 'admin_lock_guard NOT INSTALLED: % has no TRIGGER right on %', current_user, missing;
    RETURN 'skipped: no TRIGGER right on ' || missing;
  END IF;
  FOR t IN SELECT * FROM (VALUES
      ('ipos', '', true, ''), ('ipo_details', '', true, ''), ('financial_data', '', true, ''),
      ('listing_performance', '', true, ''), ('ipo_financials', '', true, ''), ('ipo_scores', '', true, ''),
      ('documents', 'id', true, ''), ('peer_companies', 'normalized_name', true, 'list'),
      ('ipo_valuation', 'pricing_event', true, ''), ('promoters', '', false, 'list'),
      ('anchor_investors', '', false, 'list'), ('ipo_intermediaries', '', false, 'list'),
      ('financial_statements', '', false, 'list'), ('ipo_risk_factors', '', false, 'list')) AS v(tbl, key, values_guarded, list)
  LOOP
    IF t.values_guarded THEN
      EXECUTE format('CREATE OR REPLACE TRIGGER admin_lock_guard BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION admin_lock_guard(%s)',
                     t.tbl, CASE WHEN t.key = '' THEN '' ELSE quote_literal(t.key) END);
    END IF;
    -- AFTER, so an upsert that only updates is not taken for an insert.
    EXECUTE format('CREATE OR REPLACE TRIGGER admin_lock_guard_rows AFTER INSERT %s ON %I FOR EACH ROW EXECUTE FUNCTION admin_lock_guard_rows(%L, %L)',
                   CASE WHEN t.list = 'list' THEN 'OR UPDATE' ELSE '' END, t.tbl, t.key, t.list);
    -- BEFORE, so the hold is still there when the delete of an IPO cascades.
    EXECUTE format('CREATE OR REPLACE TRIGGER admin_lock_guard_delete BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION admin_lock_guard_rows(%L, %L)',
                   t.tbl, t.key, t.list);
    EXECUTE format('CREATE OR REPLACE TRIGGER admin_lock_guard_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION admin_lock_guard_truncate(%L)',
                   t.tbl, t.key);
  END LOOP;
  RETURN 'installed';
END
$$;--> statement-breakpoint
SELECT install_admin_lock_guard();
