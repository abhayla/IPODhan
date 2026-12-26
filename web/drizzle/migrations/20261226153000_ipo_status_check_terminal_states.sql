-- Some databases carry a check on ipos.status that predates the migrations and allows none of the terminal
-- states the enum has had since 0046, so WITHDRAWN, POSTPONED and DELISTED writes are refused there.
-- Replaced only where it exists; the wider list keeps every old value, so an older app version still writes.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ipos_status_check' AND conrelid = to_regclass('ipos')) THEN
    PERFORM set_config('lock_timeout', '5s', true);
    ALTER TABLE ipos DROP CONSTRAINT ipos_status_check;
    ALTER TABLE ipos ADD CONSTRAINT ipos_status_check CHECK ((status)::text = ANY (ARRAY[
      'UPCOMING', 'OPEN', 'LIVE', 'CLOSED', 'LISTED', 'WITHDRAWN', 'POSTPONED', 'DELISTED']::text[]));
  END IF;
END $$;
