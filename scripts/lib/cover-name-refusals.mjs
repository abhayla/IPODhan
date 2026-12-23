// Nightly check `d_cover_name_refusals` (OD-196). Every document the download verifier refused
// because its cover page did not print the IPO's stored company name (outcome
// `rejected:wrong_company`, kept on document_fetch_state.last_attempt, the last run's attempts per
// IPO and document type). The cover check is exact since OD-196, so a REAL cover that spells the
// name differently from the stored name is refused too: this lists each refusal with the stored
// name and the refused URL so a wrongly refused real cover is read by hand the next morning, not
// found by its missing fields. The cover text itself is not stored, so the printed name is read by
// opening the URL. A refusal is also what a genuinely wrong document looks like (the F8 class), so
// a listing here is a reading task, not by itself a defect.
// OD-275 adds the two "not proven" outcomes: a wrongly refused real document lands there first.
export const COVER_REFUSAL_OUTCOMES = ['rejected:wrong_company', 'rejected:unproven_company', 'rejected:unreadable_cover'];

export const COVER_REFUSALS_SQL = `
  SELECT i.slug, i.company_name AS "companyName", s.doc_type::text AS "docType",
         a->>'source' AS source, a->>'url' AS url, a->>'outcome' AS outcome, s.last_attempt_at AS "lastAttemptAt"
    FROM document_fetch_state s
    JOIN ipos i ON i.id = s.ipo_id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.last_attempt) = 'array' THEN s.last_attempt ELSE '[]'::jsonb END
    ) AS a
   WHERE a->>'outcome' IN (${COVER_REFUSAL_OUTCOMES.map((o) => `'${o}'`).join(', ')})
   ORDER BY i.slug, s.doc_type, a->>'source'`;

/** One line per refusal, by IPO, stored name, document type and source (signal-ownership R1). */
export function describeCoverRefusal(r) {
  const when = r.lastAttemptAt ? ` last tried ${new Date(r.lastAttemptAt).toISOString().slice(0, 10)}` : '';
  return `${r.slug} (stored name "${r.companyName}"): ${r.docType} from ${r.source ?? 'unknown source'} refused (${String(r.outcome ?? 'rejected:wrong_company').replace('rejected:', '')}), cover did not prove that name${when}: ${r.url ?? 'no url'}`;
}
