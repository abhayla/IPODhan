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
-- Safe on every slot, in each state a slot can be in:
--   * Already applied (hand-applied gated file, or this migration re-run):
--     a constraint whose name, type and column list all match is left alone;
--     a column already at the wide type is not touched.
--   * Not applied, data clean: widens the columns (lossless USING casts, one
--     table rewrite) and swaps/adds the four UNIQUE constraints.
--   * Not applied, data NOT ready: the precheck below RAISES before any DDL,
--     naming each problem. drizzle-kit migrate runs all pending migrations in
--     one transaction (drizzle-orm pg-core dialect migrate), so the deploy stops
--     with nothing changed, the widening included. A problem is:
--       - rows that would COLLIDE under the exact constraint key ('' included:
--         two '' rows for one IPO collide; a single '' row does not, and is
--         never refused - the backfill cannot key every row, e.g. its nullKey /
--         skippedHeld rows, and a UNIQUE constraint does not need it to);
--       - an object already carrying the constraint's name with a different
--         type or column list (a constraint, or a bare unique index);
--       - a view depending on a listing_performance column that needs widening.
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
  nblank bigint;
  live_cols text[];
  live_type "char";
  views text;
  t record;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('promoters', 'unique_promoters_ipo_id_normalized_name',
        ARRAY['ipo_id', 'normalized_name'], 'normalized_name', 'backfill-normalized-name.ts --apply'),
      ('peer_companies', 'unique_peer_companies_ipo_id_normalized_name',
        ARRAY['ipo_id', 'normalized_name'], 'normalized_name', 'backfill-normalized-name.ts --apply'),
      ('ipo_intermediaries', 'unique_ipo_intermediaries_ipo_id_role_normalized_name',
        ARRAY['ipo_id', 'role', 'normalized_name'], 'normalized_name', 'backfill-normalized-name.ts --apply'),
      ('ipo_risk_factors', 'unique_ipo_risk_factors_ipo_heading_hash',
        ARRAY['ipo_id', 'heading_hash'], 'heading_hash',
        'repair-risk-factor-heading-hash.ts --backfill --apply, then --dedupe --apply')
    ) AS v(tbl, con, keycols, keycol, remedy)
  LOOP
    SELECT c.contype,
           (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
      INTO live_type, live_cols
      FROM pg_constraint c
     WHERE c.conrelid = to_regclass('public.' || t.tbl) AND c.conname = t.con;

    IF FOUND THEN
      IF live_type <> 'u' OR live_cols IS DISTINCT FROM t.keycols THEN
        problems := problems || format('%s: constraint %s exists as type %s on (%s), expected UNIQUE (%s)',
          t.tbl, t.con, live_type, array_to_string(live_cols, ', '), array_to_string(t.keycols, ', '));
      END IF;
      CONTINUE;
    END IF;

    IF to_regclass('public.' || quote_ident(t.con)) IS NOT NULL THEN
      problems := problems || format('%s: a relation named %s exists that is not its UNIQUE constraint (drop or rename it)',
        t.tbl, t.con);
      CONTINUE;
    END IF;

    EXECUTE format(
      'SELECT coalesce(sum(c - 1), 0), coalesce(sum(c - 1) FILTER (WHERE k = %L), 0)
         FROM (SELECT %I AS k, count(*) AS c FROM %I GROUP BY %s HAVING count(*) > 1) d',
      '', t.keycol, t.tbl,
      (SELECT string_agg(quote_ident(x), ', ') FROM unnest(t.keycols) AS x))
      INTO n, nblank;
    IF n > 0 THEN
      problems := problems || format('%s: %s surplus row(s) sharing (%s), %s of them with %s = '''' (run %s)',
        t.tbl, n, array_to_string(t.keycols, ', '), nblank, t.keycol, t.remedy);
    END IF;
  END LOOP;

  -- C3 cannot run under a dependent view (ALTER COLUMN TYPE refuses).
  SELECT string_agg(DISTINCT v.relname, ', ')
    INTO views
    FROM pg_depend d
    JOIN pg_rewrite r ON r.oid = d.objid
    JOIN pg_class v ON v.oid = r.ev_class
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
   WHERE d.refobjid = to_regclass('public.listing_performance')
     AND v.oid <> d.refobjid
     AND a.attname IN ('listing_price', 'issue_price', 'current_price', 'current_price_bse',
                       'current_price_nse', 'listing_gain_percent', 'current_gain_percent')
     AND format_type(a.atttypid, a.atttypmod) IN ('smallint', 'integer', 'bigint', 'numeric(5,2)');
  IF views IS NOT NULL THEN
    problems := problems || format('listing_performance: view(s) %s depend on a column that must be widened', views);
  END IF;

  IF array_length(problems, 1) > 0 THEN
    RAISE EXCEPTION 'promote_gated_c3_e1_e2: slot not ready, nothing applied: %. Repair per docs/ops/prod-ops-recipes.md 8c/8d, then re-run drizzle-kit migrate.',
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
-- E1 + E2: add each row-key constraint where it is missing (the precheck has
-- already refused a same-named object of the wrong shape).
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
--> statement-breakpoint
-- Do not leak the 5s lock_timeout into migrations later in the same batch.
SET LOCAL lock_timeout TO DEFAULT;
