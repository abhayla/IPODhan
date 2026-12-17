-- W5b (write path, designlog D3, D6, D31): the rank rules as data, one row per rule set and field group.
-- Same seed on prod and staging; nothing reads the table until the resolver (W6). Additive; idempotent;
-- a re-run never overwrites an admin edit (ON CONFLICT DO NOTHING).
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "write_path_rank_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_set" varchar(20) NOT NULL,
	"field_group" varchar(40) NOT NULL,
	"tiers" jsonb NOT NULL,
	"updated_by" varchar(100) DEFAULT 'seed' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "unique_write_path_rank_rule" UNIQUE("rule_set","field_group")
);
--> statement-breakpoint
INSERT INTO "write_path_rank_rules" ("rule_set", "field_group", "tiers") VALUES
('NSE_MAINBOARD', 'date', '[["NSE"],["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_MAINBOARD', 'price', '[["NSE"],["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_MAINBOARD', 'size', '[["NSE"],["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_MAINBOARD', 'anchor', '[["NSE"],["BSE"],["ANCHOR_REPORT"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_MAINBOARD', 'other', '[["NSE"],["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_MAINBOARD', 'date', '[["BSE"],["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_MAINBOARD', 'price', '[["BSE"],["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_MAINBOARD', 'size', '[["BSE"],["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_MAINBOARD', 'anchor', '[["BSE"],["NSE"],["ANCHOR_REPORT"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_MAINBOARD', 'other', '[["BSE"],["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_SME', 'date', '[["NSE"],["RHP","CORRIGENDUM","ADDENDUM"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_SME', 'price', '[["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_SME', 'size', '[["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_SME', 'anchor', '[["NSE"],["ANCHOR_REPORT"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('NSE_SME', 'other', '[["NSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_SME', 'date', '[["BSE"],["RHP","CORRIGENDUM","ADDENDUM"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_SME', 'price', '[["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_SME', 'size', '[["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_SME', 'anchor', '[["BSE"],["ANCHOR_REPORT"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('BSE_SME', 'other', '[["BSE"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('SME_ANY_VENUE', 'date', '[["RHP","CORRIGENDUM","ADDENDUM"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('SME_ANY_VENUE', 'price', '[["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('SME_ANY_VENUE', 'size', '[["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('SME_ANY_VENUE', 'anchor', '[["ANCHOR_REPORT"],["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb),
('SME_ANY_VENUE', 'other', '[["ADVERT","CORRIGENDUM","ADDENDUM"],["RHP"],["DRHP"],["CHITTORGARH"],["LEGACY"]]'::jsonb)
ON CONFLICT ("rule_set", "field_group") DO NOTHING;
