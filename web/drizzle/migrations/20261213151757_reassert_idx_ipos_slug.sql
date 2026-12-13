-- Re-assert the slug index on every database.
--
-- RCA: production's schema predates the journal and was baselined (its ledger holds
-- `baseline:` rows for 0000-0013), so the index 0000_initial_schema creates never ran
-- there. schema.ts declares it, and the deploy's schema-drift assert refused the flip on
-- 2026-12-13 (run 49125794175) with every migration already applied:
--   [MISSING_INDEX] "ipos.idx_ipos_slug" is declared in schema.ts but does not exist
-- A database that has the index (staging, CI, a fresh database) is left as it is.
CREATE INDEX IF NOT EXISTS "idx_ipos_slug" ON "ipos" USING btree ("slug");
