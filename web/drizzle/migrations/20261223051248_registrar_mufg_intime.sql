-- E-registrar-id-unknown-name: Link Intime India Private Limited became MUFG Intime India Private Limited on
-- 31 December 2024 (RTA name-change filings on NSE and BSE; SEBI registrar INR000004058). The IPO page's registrar
-- card reads this row, so every IPO linked to it showed the old name. Links and contact fields are unchanged.
UPDATE "registrars"
SET "name" = 'MUFG Intime India Pvt Ltd', "short_name" = 'MUFG Intime', "updated_at" = now()
WHERE "name" = 'Link Intime India Pvt Ltd';
