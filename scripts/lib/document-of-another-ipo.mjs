// Nightly check `d_document_of_another_ipo` (OD-177, class
// document-of-another-ipo-read-onto-this-ipo). Two legs, both "an IPO holds a document that is
// another IPO's":
//   cin    - an active document's recorded CIN receipt is the stored CIN of ANOTHER ipos row of a
//            different company opening within 30 days (the rule of
//            scraper/src/services/document-other-ipo-guard.ts, restated in SQL);
//   sha256 - the same bytes are an active document on two ipos rows whose stored CINs differ and
//            whose open dates are within 30 days (catches a wrong document that printed no CIN).
// Repair for both: scraper/scripts/repair-foreign-documents.ts (workflow repair-foreign-documents.yml).
export const TWIN_OPEN_WINDOW_DAYS = 30;

const CIN = (col) => `upper(regexp_replace(${col}, '\\s+', '', 'g'))`;
const DIFFERENT_COMPANY = `lower(btrim(i.company_name)) <> lower(btrim(o.company_name)) AND i.slug <> o.slug`;
const OPEN_WITHIN = `i.open_date IS NOT NULL AND o.open_date IS NOT NULL
        AND abs(i.open_date::date - o.open_date::date) <= ${TWIN_OPEN_WINDOW_DAYS}`;

export const CIN_LEG_SQL = `
  SELECT 'cin' AS leg, d.id AS "documentId", d.type::text AS "docType", left(d.sha256, 8) AS sha8,
         i.slug, i.company_name AS "companyName", o.slug AS "ownerSlug", ${CIN('r.value')} AS "printedCin"
    FROM document_field_receipts r
    JOIN documents d ON d.id = r.document_id AND d.is_active IS NOT FALSE
    JOIN ipos i ON i.id = d.ipo_id
    JOIN ipos o ON o.id <> i.id AND ${CIN('o.cin')} = ${CIN('r.value')}
   WHERE r.table_name = 'ipos' AND r.row_key = '' AND r.field_name = 'cin' AND r.value IS NOT NULL
     AND i.cin IS NOT NULL AND ${CIN('i.cin')} <> ${CIN('r.value')}
     AND ${DIFFERENT_COMPANY}
     AND ${OPEN_WITHIN}
   ORDER BY i.slug, d.id`;

export const SHA_LEG_SQL = `
  SELECT 'sha256' AS leg, d.id AS "documentId", d.type::text AS "docType", left(d.sha256, 8) AS sha8,
         i.slug, i.company_name AS "companyName", o.slug AS "ownerSlug", NULL AS "printedCin"
    FROM documents d
    JOIN ipos i ON i.id = d.ipo_id
    JOIN documents od ON od.sha256 = d.sha256 AND od.ipo_id <> d.ipo_id AND od.is_active IS NOT FALSE
    JOIN ipos o ON o.id = od.ipo_id
   WHERE d.sha256 IS NOT NULL AND d.is_active IS NOT FALSE
     AND i.cin IS NOT NULL AND o.cin IS NOT NULL AND ${CIN('i.cin')} <> ${CIN('o.cin')}
     AND ${DIFFERENT_COMPANY}
     AND ${OPEN_WITHIN}
   ORDER BY i.slug, d.id`;

/** One line per finding, by name (signal-ownership R1). */
export function describeForeignDocument(r) {
  const what = r.leg === 'cin'
    ? `prints CIN ${r.printedCin}, which is ${r.ownerSlug}`
    : `has the same bytes as a document of ${r.ownerSlug}`;
  return `${r.slug} (${r.companyName}): ${r.docType} ${r.documentId} sha=${r.sha8 ?? 'none'} ${what}`;
}

/**
 * The cin leg names the holder exactly. The sha256 leg sees a pair from both sides and cannot say
 * which IPO the bytes belong to, so both rows stay, but a document the cin leg already named is
 * not listed twice.
 */
export function mergeForeignDocumentFindings(cinRows, shaRows) {
  const seen = new Set(cinRows.map((r) => String(r.documentId)));
  const out = [...cinRows];
  for (const r of shaRows) {
    const key = String(r.documentId);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}
