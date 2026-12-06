-- Promote _gated/C3, _gated/E1 and _gated/E2 into the journal.
--
-- RCA: schema.ts has declared the end state of these three gated files since
-- they were written (listing_performance numeric(10,2)/numeric(7,2); the row-key
-- UNIQUE constraints on promoters, peer_companies, ipo_intermediaries and
-- ipo_risk_factors), but the DDL lived only in _gated/, outside meta/_journal.json.
-- So every database built from the journal (a fresh slot, ipodhan_test,
-- pr-gate's replay job) drifted from schema.ts by exactly 11 findings, and
-- pr-gate/deploy-linux.sh suppressed them with SCHEMA_DRIFT_IGNORE_GATED=1.
-- Same promotion pattern as #1176 (_gated/B2 -> 20261001031338).
--
-- Safe on every slot, in each of the three states a slot can be in:
--   * Already applied (hand-applied gated file, or this migration re-run):
--     every step is guarded by the live catalog and does nothing.
--   * Not applied, data clean: widens the seven columns (lossless USING
--     casts, one table rewrite) and swaps/adds the four UNIQUE constraints.
--   * Not applied, data NOT ready ('' row keys not yet backfilled, or rows
--     sharing a key): RAISES before any DDL, naming each table, the count
--     and the repair recipe. drizzle-kit migrate runs the pending migrations
--     in one transaction, so the deploy stops with nothing changed (the
--     widening included), instead of dying on row two of an ADD CONSTRAINT.
--     Repair: docs/ops/prod-ops-recipes.md 8c (backfill-normalized-name.ts)
--     and 8d (repair-risk-factor-heading-hash.ts --backfill / --dedupe).
--
-- Deliberately NOT done here: dropping the '' DEFAULT on normalized_name /
-- heading_hash (E1/E2's last statements). schema.ts still declares that
-- default; dropping it is a separate schema.ts change.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
DO $$
DECLARE
  problems text[] := '{}';
  n bigint;
  t record;
BEGIN
  -- Precheck the E1 tables whose constraint is not yet present.
  FOR t IN
    SELECT * FROM (VALUES
      ('promoters', 'unique_promoters_ipo_id_normalized_name', 'ipo_id, normalized_name'),
      ('peer_companies', 'unique_peer_companies_ipo_id_normalized_name', 'ipo_id, normalized_name'),
      ('ipo_intermediaries', 'unique_ipo_intermediaries_ipo_id_role_normalized_name', 'ipo_id, role, normalized_name')
    ) AS v(tbl, con, keycols)
  LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.' || t.tbl) AND conname = t.con
    );
    EXECUTE format('SELECT count(*) FROM %I WHERE normalized_name = %L', t.tbl, '') INTO n;
    IF n > 0 THEN
      problems := problems || format('%s: %s row(s) with normalized_name = '''' (run backfill-normalized-name.ts --apply)', t.tbl, n);
    END IF;
    EXECUTE format(
      'SELECT coalesce(sum(c - 1), 0) FROM (SELECT count(*) c FROM %I WHERE normalized_name <> %L GROUP BY %s HAVING count(*) > 1) d',
      t.tbl, '', t.keycols) INTO n;
    IF n > 0 THEN
      problems := problems || format('%s: %s surplus row(s) sharing (%s)', t.tbl, n, t.keycols);
    END IF;
  END LOOP;

  -- Precheck E2 if the heading_hash key is not yet present.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = to_regclass('public.ipo_risk_factors') AND conname = 'unique_ipo_risk_factors_ipo_heading_hash'
  ) THEN
    SELECT count(*) INTO n FROM ipo_risk_factors WHERE heading_hash = '';
    IF n > 0 THEN
      problems := problems || format('ipo_risk_factors: %s row(s) with heading_hash = '''' (run repair-risk-factor-heading-hash.ts --backfill --apply)', n);
    END IF;
    SELECT coalesce(sum(c - 1), 0) INTO n FROM (
      SELECT count(*) c FROM ipo_risk_factors WHERE heading_hash <> '' GROUP BY ipo_id, heading_hash HAVING count(*) > 1
    ) d;
    IF n > 0 THEN
      problems := problems || format('ipo_risk_factors: %s surplus row(s) sharing (ipo_id, heading_hash) (run repair-risk-factor-heading-hash.ts --dedupe --apply)', n);
    END IF;
  END IF;

  IF array_length(problems, 1) > 0 THEN
    RAISE EXCEPTION 'promote_gated_c3_e1_e2: row keys not ready on this slot, nothing applied: %. Repair per docs/ops/prod-ops-recipes.md 8c/8d, then re-run drizzle-kit migrate.',
      array_to_string(problems, '; ');
  END IF;
END $$;
--> statement-breakpoint
-- C3: widen listing_performance (only columns still at the narrow type).
DO $$
DECLARE
  clauses text;
BEGIN
  SELECT string_agg(
           format('ALTER COLUMN %I TYPE %s USING %I::%s', a.attname, v.target, a.attname, v.target),
           ', ' ORDER BY a.attnum)
    INTO clauses
    FROM pg_attribute a
    JOIN (VALUES
      ('listing_price', 'numeric(10,2)'), ('issue_price', 'numeric(10,2)'), ('current_price', 'numeric(10,2)'),
      ('current_price_bse', 'numeric(10,2)'), ('current_price_nse', 'numeric(10,2)'),
      ('listing_gain_percent', 'numeric(7,2)'), ('current_gain_percent', 'numeric(7,2)')
    ) AS v(col, target) ON v.col = a.attname
   WHERE a.attrelid = to_regclass('public.listing_performance')
     AND NOT a.attisdropped
     AND a.attnum > 0
     AND format_type(a.atttypid, a.atttypmod) IN ('smallint', 'integer', 'bigint', 'numeric(5,2)');
  IF clauses IS NOT NULL THEN
    EXECUTE 'ALTER TABLE "listing_performance" ' || clauses;
  END IF;
END $$;
--> statement-breakpoint
-- E1 + E2: add each row-key constraint only where it is missing; E2 also drops
-- the positional key it replaces.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('ipo_intermediaries', 'unique_ipo_intermediaries_ipo_id_role_normalized_name', '"ipo_id","role","normalized_name"'),
      ('peer_companies', 'unique_peer_companies_ipo_id_normalized_name', '"ipo_id","normalized_name"'),
      ('promoters', 'unique_promoters_ipo_id_normalized_name', '"ipo_id","normalized_name"'),
      ('ipo_risk_factors', 'unique_ipo_risk_factors_ipo_heading_hash', '"ipo_id","heading_hash"')
    ) AS v(tbl, con, cols)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.' || t.tbl) AND conname = t.con
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I UNIQUE (%s)', t.tbl, t.con, t.cols);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "ipo_risk_factors" DROP CONSTRAINT IF EXISTS "unique_ipo_risk_factors_ipo_seq";
