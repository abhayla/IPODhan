-- Browser-test sample data: move every stored date forward to the day of the run (India date).
--
-- The sample database is a snapshot with fixed dates. An IPO past its close date reads Closed,
-- so a snapshot a few days old has no open IPO and the card tests fail. Shifting all dates by
-- the snapshot's age keeps the data exactly as it looked on the day it was made.
--
-- The snapshot is e2e-baseline/seed.dump in the project folder. After restoring and migrating it:
--   psql -v ON_ERROR_STOP=1 -d ipodhan_test -f scripts/tests/refresh-sample-dates.sql
-- Safe to run again (the shift is measured from ipos.created_at, which moves too).
DO $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  days integer;
  t record;
  missing text;
BEGIN
  IF current_database() <> 'ipodhan_test' THEN
    RAISE EXCEPTION 'refresh-sample-dates.sql rewrites every date; it only runs on ipodhan_test, not %', current_database();
  END IF;

  -- Timestamps are stored in UTC.
  SELECT today - (max(created_at) AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date INTO days FROM ipos;
  IF days IS NULL THEN
    RAISE EXCEPTION 'no IPOs: restore the sample data first';
  END IF;

  -- market_holidays and regulatory_limits are real calendar facts, not sample data.
  FOR t IN
    SELECT c.table_name,
           string_agg(
             format('%I = %I + %s', c.column_name, c.column_name,
                    CASE WHEN c.data_type = 'date' THEN days::text ELSE format('make_interval(days => %s)', days) END),
             ', ') AS assignments
    FROM information_schema.columns c
    JOIN information_schema.tables b USING (table_schema, table_name)
    WHERE c.table_schema = current_schema()
      AND b.table_type = 'BASE TABLE'
      AND c.data_type IN ('date', 'timestamp without time zone', 'timestamp with time zone')
      AND c.table_name NOT IN ('market_holidays', 'regulatory_limits')
    GROUP BY c.table_name
  LOOP
    EXECUTE format('UPDATE %I SET %s', t.table_name, t.assignments);
  END LOOP;

  -- The snapshot's open SME IPOs are BSE-only or dual-listed; make one dual-listed one NSE-only.
  UPDATE ipos SET listing_exchanges = '["NSE"]'
  WHERE id = (SELECT id FROM ipos
              WHERE status = 'OPEN' AND segment = 'SME' AND listing_exchanges::jsonb = '["NSE", "BSE"]'::jsonb
              ORDER BY slug LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM ipos
                    WHERE status = 'OPEN' AND segment = 'SME' AND listing_exchanges::jsonb = '["NSE"]'::jsonb);

  -- Every kind the pages show must exist today, or the tests would fail for lack of data.
  WITH wanted AS (
    SELECT s.status, b.board
    FROM (VALUES ('OPEN'), ('UPCOMING'), ('CLOSED'), ('LISTED')) s(status)
    CROSS JOIN (VALUES ('mainboard'), ('NSE SME'), ('BSE SME')) b(board)
  )
  SELECT string_agg(w.status || ' ' || w.board, ', ') INTO missing
  FROM wanted w
  WHERE NOT EXISTS (
    SELECT 1 FROM ipos i
    WHERE i.status::text = w.status
      AND CASE w.board
            WHEN 'mainboard' THEN i.segment = 'MAINBOARD'
            ELSE i.segment = 'SME' AND i.listing_exchanges::jsonb ? split_part(w.board, ' ', 1)
          END
      AND CASE w.status
            WHEN 'OPEN' THEN i.open_date <= today AND i.close_date >= today
            WHEN 'UPCOMING' THEN i.open_date > today
            WHEN 'CLOSED' THEN i.close_date < today
            ELSE i.listing_date <= today
          END
  );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'sample data has no %', missing;
  END IF;

  RAISE NOTICE 'sample data moved % day(s) to %', days, today;
END $$;
