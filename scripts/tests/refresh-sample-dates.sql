-- Browser-test sample data: move every stored date forward to the day of the run (India date).
--
-- The sample database is a snapshot with fixed dates. An IPO past its close date reads Closed,
-- so a snapshot a few days old has no open IPO and the card tests fail. Shifting all dates by
-- the snapshot's age keeps the data exactly as it looked on the day it was made.
--
-- The snapshot is e2e-baseline/seed.dump in the project folder. After restoring and migrating it:
--   psql -v ON_ERROR_STOP=1 -d ipodhan_test -f scripts/tests/refresh-sample-dates.sql
--
-- The performance trackers show only a listed IPO with an exchange open price (OD-274) and open on the current
-- calendar year. So the sample rows get their open, close and a fresh quote, and each segment's newest listed IPOs
-- are moved into the current year. A few of the oldest are kept in the year before, for the year filter.
-- Safe to run again (the shift is measured from ipos.created_at, which moves too).
DO $$
DECLARE
  today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
  -- The latest listing day the trackers show: they cut off at the UTC day and take the year of a UTC server.
  last_listing date := (now() AT TIME ZONE 'UTC')::date - 1;
  days integer;
  t record;
  missing text;
  page_ipo uuid;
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

  -- At least 12 listed IPOs of each segment listed this year: move the newest of the older ones, with their open,
  -- close and allotment dates, so that their order in time stays. On 1 January (UTC) no listing can show yet.
  CREATE TEMP TABLE e2e_moved ON COMMIT DROP AS
  SELECT id,
         last_listing - ((n - 1) % (last_listing - date_trunc('year', last_listing)::date + 1))::int - listing_date AS delta
  FROM (
    SELECT i.id, i.listing_date,
           row_number() OVER (PARTITION BY i.segment ORDER BY i.listing_date DESC, i.slug) AS n,
           (SELECT count(*) FROM ipos c
            WHERE c.status = 'LISTED' AND c.segment = i.segment
              AND c.listing_date BETWEEN date_trunc('year', last_listing)::date AND last_listing) AS have
    FROM ipos i
    WHERE i.status = 'LISTED' AND i.listing_date < date_trunc('year', last_listing)::date
  ) older
  WHERE n <= 12 - have;

  UPDATE ipos i
  SET open_date = i.open_date + m.delta, close_date = i.close_date + m.delta,
      allotment_date = i.allotment_date + m.delta, listing_date = i.listing_date + m.delta
  FROM e2e_moved m WHERE i.id = m.id;
  UPDATE listing_performance l SET listing_date = l.listing_date + m.delta
  FROM e2e_moved m WHERE l.ipo_id = m.id;
  DROP TABLE e2e_moved;

  -- At least 3 listed IPOs of each segment listed the year before: move the oldest ones, never one of the newest 12.
  CREATE TEMP TABLE e2e_moved ON COMMIT DROP AS
  SELECT id, date_trunc('year', last_listing)::date - 30 - (n::int % 3) - listing_date AS delta
  FROM (
    SELECT i.id, i.segment, i.listing_date,
           row_number() OVER (PARTITION BY i.segment ORDER BY i.listing_date, i.slug) AS n,
           count(*) OVER (PARTITION BY i.segment) AS listed,
           (SELECT count(*) FROM ipos p
            WHERE p.status = 'LISTED' AND p.segment = i.segment
              AND date_trunc('year', p.listing_date) = date_trunc('year', last_listing) - interval '1 year') AS have
    FROM ipos i
    WHERE i.status = 'LISTED'
  ) oldest
  WHERE have < 3 AND n <= least(3, listed - 12);

  UPDATE ipos i
  SET open_date = i.open_date + m.delta, close_date = i.close_date + m.delta,
      allotment_date = i.allotment_date + m.delta, listing_date = i.listing_date + m.delta
  FROM e2e_moved m WHERE i.id = m.id;
  UPDATE listing_performance l SET listing_date = l.listing_date + m.delta
  FROM e2e_moved m WHERE l.ipo_id = m.id;
  DROP TABLE e2e_moved;

  -- What the exchange files and the price job give a real listed IPO; the snapshot was made before these columns.
  UPDATE listing_performance
  SET listing_open_price = listing_price, listing_close_price = round(listing_price * 1.01, 2)
  WHERE listing_open_price IS NULL;
  UPDATE listing_performance
  SET current_price_nse = current_price, current_price_nse_as_of = (now() AT TIME ZONE 'UTC') - interval '1 hour'
  WHERE current_price IS NOT NULL;

  -- The snapshot's open SME IPOs are BSE-only or dual-listed; make one dual-listed one NSE-only.
  UPDATE ipos SET listing_exchanges = '["NSE"]'
  WHERE id = (SELECT id FROM ipos
              WHERE status = 'OPEN' AND segment = 'SME' AND listing_exchanges::jsonb = '["NSE", "BSE"]'::jsonb
              ORDER BY slug LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM ipos
                    WHERE status = 'OPEN' AND segment = 'SME' AND listing_exchanges::jsonb = '["NSE"]'::jsonb);

  -- The snapshot has no subscription, anchor or peer rows, so the IPO page's blocks for them had nothing to show:
  -- one open mainboard IPO gets them. Skipped where the tables are not beside ipos (the script's own test).
  IF to_regclass(current_schema() || '.subscriptions') IS NOT NULL THEN
    SELECT id INTO page_ipo FROM ipos WHERE slug = 'digital-automobile-enterprises';
    IF page_ipo IS NULL THEN
      RAISE EXCEPTION 'sample data has no IPO for the page blocks';
    END IF;
    DELETE FROM subscriptions WHERE ipo_id = page_ipo;
    INSERT INTO subscriptions (ipo_id, "timestamp", qib_subscription, nii_subscription, retail_subscription,
      b_nii_subscription, s_nii_subscription, total_subscription)
    VALUES (page_ipo, (now() AT TIME ZONE 'UTC') - interval '1 day', 1.10, 2.20, 3.30, 2.40, 1.80, 2.15),
           (page_ipo, (now() AT TIME ZONE 'UTC') - interval '1 hour', 12.34, 23.45, 4.56, 25.67, 19.01, 11.22);
    DELETE FROM anchor_investors WHERE ipo_id = page_ipo;
    INSERT INTO anchor_investors (ipo_id, bid_date, total_shares_offered, total_amount_raised, anchor_investors_count)
    VALUES (page_ipo, today - 3, 2500000, 1712500000, 12);
    DELETE FROM peer_companies WHERE ipo_id = page_ipo;
    INSERT INTO peer_companies (ipo_id, company_name, normalized_name, is_listed, pe_ratio, eps, ronw, nav, pbv_ratio)
    VALUES (page_ipo, 'Sample Peer Finance Limited', 'sample peer finance', true, 24.50, 12.30, 15.25, 110.40, 3.10),
           (page_ipo, 'Sample Peer Capital Limited', 'sample peer capital', true, 31.75, 8.60, 11.50, 72.15, 2.45);

    -- The snapshot has no registrar rows, so no registrar link could show.
    INSERT INTO registrars (name, website) SELECT 'Sample Registrar Services', 'https://registrar.example.com'
    WHERE NOT EXISTS (SELECT 1 FROM registrars WHERE name = 'Sample Registrar Services');
    UPDATE ipos SET registrar_id = (SELECT id FROM registrars WHERE name = 'Sample Registrar Services') WHERE id = page_ipo;

    -- And one upcoming IPO with no ISIN or symbol yet, as a new issue has.
    UPDATE ipos SET isin = NULL, symbol = NULL WHERE slug = 'urban-manufacturing';
  END IF;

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
