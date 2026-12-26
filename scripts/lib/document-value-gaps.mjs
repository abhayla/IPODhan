// Turns two reads of the database into one list: what a live IPO's documents did not give us, and why.
// `NOT_PRINTED` is left out: the document does not print the value, so nothing of ours failed.
import { CROSS_CHECK_KINDS, splitExtractionFailureRows } from './field-extraction-failures-split.mjs';

// Statement rows of live IPOs whose final document (RHP or prospectus) was read. A figure that document
// did not give stays blank (never refilled from the draft), so the blank is listed here. An IPO with
// no statement row at all comes back with a null fiscal year.
function blankFigures(figureRows) {
  return (figureRows ?? []).flatMap((r) => {
    const blank = (field, detail) => ({ slug: r.slug, status: r.status, field, kind: 'missed', detail });
    if (r.fiscal_year === null) return [blank('financial_statements', 'no figures from the final document')];
    return ['revenue', 'ebitda', 'pat', 'eps_basic']
      .filter((column) => r[column] === null)
      .map((column) => blank(`financial_statements FY${r.fiscal_year}/${r.basis} ${column}`, 'blank after the final document was read'));
  });
}

// A final document that could not be searched out of a table leaves it empty, never the draft's rows.
const TABLES = { peers: 'peer_companies', risks: 'ipo_risk_factors', promoters: 'promoters' };
function emptyTables(tableRows) {
  return (tableRows ?? []).flatMap((r) =>
    Object.entries(TABLES)
      .filter(([count]) => Number(r[count]) === 0)
      .map(([, field]) => ({ slug: r.slug, status: r.status, field, kind: 'missed', detail: 'no rows after the final document was read' }))
  );
}

export function classifyGaps(failureRows, documentRows, figureRows, tableRows) {
  const { rejections, crossChecks } = splitExtractionFailureRows(failureRows);
  const values = [...rejections, ...crossChecks].map((r) => ({
    slug: r.slug,
    status: r.status,
    field: `${r.table_name}.${r.field_name}`,
    // A value was read and a rule rejected it, or no value was read at all.
    kind: CROSS_CHECK_KINDS.get(r.rule_id) ?? (r.extracted_value === null || r.extracted_value === '' ? 'missed' : 'refused'),
    detail: `${r.rule_id}: ${r.cause}`,
    ...(r.extracted_value ? { read: r.extracted_value } : {}),
  }));
  const unread = (documentRows ?? []).map((d) => ({
    slug: d.slug,
    status: d.status,
    field: d.doc_type,
    kind: 'unread',
    detail: d.extraction_status,
  }));
  return [...values, ...blankFigures(figureRows), ...emptyTables(tableRows), ...unread];
}

/**
 * OD-317: make `env` decide field switches as the scraper does. Its values come from scraper/.env and
 * the slot name; the web app's env, loaded for the database URL, must not add or change a switch.
 */
export function useScraperSwitches(env, scraperEnv) {
  for (const key of Object.keys(env)) if (key.startsWith('ENABLE_')) delete env[key];
  for (const [key, value] of Object.entries(scraperEnv)) if (key.startsWith('ENABLE_') || key === 'DEPLOY_SLOT') env[key] = value;
  env.DEPLOY_SLOT ||= env.SLOT;
}

/**
 * OD-317: every current IPO's final filing still waiting for a re-read, and why. `needsReread` is the
 * scraper's own rule; `hasFile` answers true, false, or null when the store cannot be looked at.
 */
export function rereadGaps(rows, { needsReread, hasFile, inWindow = () => true }) {
  return (rows ?? [])
    .filter((r) => needsReread(r.doc_type, r.version, r.switches))
    .map((r) => {
      const file = hasFile(r);
      const failed = r.extraction_error?.startsWith('refetch_failed: ') ? r.extraction_error : null;
      const detail = file === true ? 'waiting, file stored'
        : file === false ? `file purged${failed ? `, ${failed}` : ''}`
        : 'waiting, file store not readable';
      // D177: older IPOs are left for the consolidated scan, so they are counted apart from the queue.
      const kind = inWindow(r) ? 'reread' : 'reread_older';
      return { slug: r.slug, status: r.status, field: r.doc_type, kind, detail };
    });
}

export function formatGaps(gaps) {
  const count = (kind) => gaps.filter((g) => g.kind === kind).length;
  const head = `DOCUMENT_GAPS ipos=${new Set(gaps.map((g) => g.slug)).size} refused=${count('refused')} missed=${count('missed')} unread=${count('unread')} mismatch=${count('mismatch')} newer_missing=${count('newer_missing')} unwitnessed=${count('unwitnessed')} reread=${count('reread')} reread_older=${count('reread_older')}`;
  const lines = gaps.map(
    (g) => `${g.slug} (${g.status}) ${g.kind} ${g.field}: ${String(g.detail).slice(0, 200)}${g.read ? ` [read: ${String(g.read).slice(0, 80)}]` : ''}`
  );
  return [head, ...lines].join('\n');
}
