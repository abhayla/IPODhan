import { NEW_FIELDS } from '@ipodhan/shared/write-path';

// D52 / D63: Chittorgarh only CHECKS a document-only field, it never fills one. The page fields come from the
// new-field registry (a field whose sources omit CHITTORGARH); the lists below are the tables and columns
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
    'mcap_at_cap', 'pe_at_cap', 'mcap_at_floor', 'pe_at_floor', 'ronw_weighted_3y', 'shares_at_floor', 'shares_at_cap',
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
    ...NEW_FIELDS.filter((f) => !f.sources.includes('CHITTORGARH')).flatMap((f) => Object.entries(f.storage)),
    ...Object.entries(EXTRA_COLUMNS),
  ].flatMap(([table, columns]) => columns.map((column) => `${table}.${fold(column)}`))
);

export function isDocumentOnlyField(tableName: string, fieldName: string): boolean {
  return WHOLE_TABLES.includes(tableName) || COLUMNS.has(`${tableName}.${fold(fieldName)}`);
}
