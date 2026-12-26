import { NEW_FIELDS } from '@ipodhan/shared/write-path';

// D52 / D63: an ordinary write door takes no Chittorgarh value for a document-only field (D94 fills the figures
// through `chittorgarh-value-fill.ts` alone). The page fields come from the new-field registry (a field whose
// sources omit CHITTORGARH, or that is `checkedFillOnly`); the lists below are the tables and columns
// that hold the same kinds of figure (financials, shareholding, KPIs, peers, risks, reservation) but are not
// registry storage.
const WHOLE_TABLES = [
  'financial_data',
  'financial_statements',
  'peer_companies',
  'promoters',
  'promoter_acquisition_ranges',
  'ipo_risk_factors',
  'brlm_track_record',
];

const EXTRA_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  ipo_valuation: [
    'mcap_at_cap', 'pe_at_cap', 'holding_post_pct_at_floor', 'holding_post_pct_at_cap', 'mcap_at_floor', 'pe_at_floor', 'ronw_weighted_3y', 'shares_at_floor', 'shares_at_cap',
    'fresh_shares_at_floor', 'total_shares_at_floor', 'pe_not_ascertainable_reason',
  ],
  ipo_details: [
    'allocation_pct', 'qib_shares_offered', 'nii_shares_offered', 'retail_shares_offered', 'retail_max_allottees',
    'employee_shares_offered', 'anchor_shares_offered',
  ],
};

// Writers pass camelCase property names; the registry holds column names.
const fold = (name: string): string => name.replace(/_/g, '').toLowerCase();

const COLUMNS = new Set<string>(
  [
    // D94: a `checkedFillOnly` field stays refused at every ordinary door; only the checked fill writes it.
    ...NEW_FIELDS.filter((f) => f.checkedFillOnly || !f.sources.includes('CHITTORGARH')).flatMap((f) => Object.entries(f.storage)),
    ...Object.entries(EXTRA_COLUMNS),
  ].flatMap(([table, columns]) => columns.map((column) => `${table}.${fold(column)}`))
);

export function isDocumentOnlyField(tableName: string, fieldName: string): boolean {
  return WHOLE_TABLES.includes(tableName) || COLUMNS.has(`${tableName}.${fold(fieldName)}`);
}

/** A hand-run tool's `ipos` payload from Chittorgarh, without the fields Chittorgarh may only check. */
export function withoutDocumentOnlyIpoFields<T extends object>(payload: T): T {
  return Object.fromEntries(Object.entries(payload).filter(([field]) => !isDocumentOnlyField('ipos', field))) as T;
}

/**
 * What a Chittorgarh detail page may still fill: the hand-run financials backfill shares the write
 * doors' rule, so a document-only figure never reaches storage from it either.
 */
export function chittorgarhAllowedPayloads<F extends object, P>(payloads: {
  fin: F | null;
  peers: P[];
  objectives: unknown[];
}): { fin: Partial<F> | null; peers: P[]; objectives: unknown[]; refused: string[] } {
  const refused: string[] = [];
  let fin: Partial<F> | null = null;
  if (payloads.fin) {
    const entries = Object.entries(payloads.fin);
    const allowed = entries.filter(([field]) => !isDocumentOnlyField('financial_data', field));
    if (allowed.length < entries.length) refused.push('financial_data');
    fin = allowed.length > 0 ? (Object.fromEntries(allowed) as Partial<F>) : null;
  }
  const peersRefused = payloads.peers.length > 0 && isDocumentOnlyField('peer_companies', 'company_name');
  if (peersRefused) refused.push('peer_companies');
  const objectivesRefused = payloads.objectives.length > 0 && isDocumentOnlyField('ipos', 'objectives');
  if (objectivesRefused) refused.push('ipos.objectives');
  return {
    fin,
    peers: peersRefused ? [] : payloads.peers,
    objectives: objectivesRefused ? [] : payloads.objectives,
    refused,
  };
}

/** The same rule as data, for the plain-Node detection floor (mirrored in config/document-only-columns.json). */
export function documentOnlyRuleAsData(): { wholeTables: string[]; columns: string[] } {
  return { wholeTables: [...WHOLE_TABLES].sort(), columns: [...COLUMNS].sort() };
}
