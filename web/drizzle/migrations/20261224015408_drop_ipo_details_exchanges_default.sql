-- Row E-ipo-details-exchanges-both: databases older than the Drizzle journal still carry
-- DEFAULT ARRAY['NSE','BSE'] on this column (infrastructure/database/migrations/002_enhanced_ipo_schema.sql, 2025-10-01),
-- so every insert that left it out claimed both boards. A database built from the journal never had it.
ALTER TABLE "ipo_details" ALTER COLUMN "exchanges" DROP DEFAULT;
