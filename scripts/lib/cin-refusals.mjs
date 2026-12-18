// Nightly check `d_cin_refusals` (E1680b). Every document refused because its cover printed a CIN that
// is not the IPO's stored `ipos.cin` (attempt outcome `identity_cin_mismatch (...)`, kept on
// document_fetch_state.last_attempt, the last run's attempts per IPO and document type). Since E1680b
// the verifier rung settles such a refusal as a miss instead of an outage, so the row no longer shows
// BLOCKED_ALL or pages the owner: this listing is the only place the refusal stays visible. A wrong
// stored CIN, or a CIN of an auditor or promoter printed on the cover, refuses a REAL document the
// same way a wrong-company document is refused, so each line is a reading task, not by itself a defect.
export const CIN_REFUSAL_PREFIX = 'identity_cin_mismatch';

export const CIN_REFUSALS_SQL = `
  SELECT i.slug, i.company_name AS "companyName", i.cin AS "storedCin", s.doc_type::text AS "docType",
         a->>'source' AS source, a->>'url' AS url, a->>'outcome' AS outcome, s.last_attempt_at AS "lastAttemptAt"
    FROM document_fetch_state s
    JOIN ipos i ON i.id = s.ipo_id
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(s.last_attempt) = 'array' THEN s.last_attempt ELSE '[]'::jsonb END
    ) AS a
   WHERE a->>'outcome' LIKE '${CIN_REFUSAL_PREFIX} (%'
   ORDER BY i.slug, s.doc_type, a->>'source'`;

/** One line per refusal: IPO, stored CIN, type, source, the printed CIN detail and the URL (signal-ownership R1). */
export function describeCinRefusal(r) {
  const when = r.lastAttemptAt ? ` last tried ${new Date(r.lastAttemptAt).toISOString().slice(0, 10)}` : '';
  const detail = String(r.outcome ?? '').replace(/^identity_cin_mismatch\s*/, '');
  return `${r.slug} (stored CIN ${r.storedCin || 'none'}): ${r.docType} from ${r.source ?? 'unknown source'} refused ${detail}${when}: ${r.url ?? 'no url'}`;
}
