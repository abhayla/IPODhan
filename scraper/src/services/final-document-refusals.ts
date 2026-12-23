/**
 * A value the final offer document (RHP, prospectus) was read and refused. The column stays blank, or as
 * stored: a draft never fills it (spec §1 document type order, OD-30). The record is a
 * `field_extraction_failures` row, so the nightly document-gaps list shows it too.
 */
export const FINAL_DOCUMENT_REFUSED = 'FINAL_DOCUMENT_REFUSED';

export interface FinalRefusal {
  tableName: 'ipos' | 'ipo_details';
  fieldName: string;
  value: string | null;
  why: string;
}

type Target = readonly [FinalRefusal['tableName'], string];
const ISSUE_SIZE: Target = ['ipos', 'issueSize'];
const OFS: readonly Target[] = [['ipo_details', 'ofsIssue'], ISSUE_SIZE];
/** Reader fields whose column is not in the one-field map (`filing-clearable-columns.ts`). */
const COMBINED_FIELDS: Readonly<Record<string, readonly Target[]>> = {
  qib_pct: [['ipo_details', 'allocationPct']],
  nii_pct: [['ipo_details', 'allocationPct']],
  retail_pct: [['ipo_details', 'allocationPct']],
  fresh_issue_amount: [ISSUE_SIZE],
  total_offer_amount_at_cap: [ISSUE_SIZE],
  ofs_amount_at_cap: OFS,
  ofs_amount: OFS,
  ofs_shares: OFS,
  issue_price_type: [['ipo_details', 'issueType']],
  book_building_regulation: [['ipo_details', 'issueType']],
  company_website: [['ipos', 'companyWebsite']],
  bid_windows: [['ipo_details', 'bidWindows']],
};

/** The columns the reader itself refused (state REFUSED: a value read and rejected, never a miss). */
export function refusedByReader(
  fields: Readonly<Record<string, unknown>>,
  oneToOne: ReadonlyArray<{ extractorField: string; tableName: string; column: string }>
): FinalRefusal[] {
  const out: FinalRefusal[] = [];
  for (const [name, raw] of Object.entries(fields)) {
    const field = raw as { state?: unknown; refused_value?: unknown; check?: { detail?: string } | null } | null;
    if (field?.state !== 'REFUSED') continue;
    const own = oneToOne
      .filter((c) => c.extractorField === name && c.tableName !== 'financial_data')
      .map((c): Target => [c.tableName as FinalRefusal['tableName'], c.column]);
    for (const [tableName, fieldName] of [...own, ...(COMBINED_FIELDS[name] ?? [])]) {
      const why = `the reader refused ${name}: ${field.check?.detail ?? 'no detail'}`;
      out.push({ tableName, fieldName, value: printableValue(field.refused_value), why });
    }
  }
  return out;
}

/** `table.column` of every open refusal. */
export function refusedByFinalDocument(
  failures: ReadonlyArray<{ tableName: string; fieldName: string; ruleId?: string | null }>
): Set<string> {
  return new Set(failures.filter((f) => f.ruleId === FINAL_DOCUMENT_REFUSED).map((f) => `${f.tableName}.${f.fieldName}`));
}

export const printableValue = (value: unknown): string | null =>
  value === null || value === undefined ? null : typeof value === 'object' ? JSON.stringify(value) : String(value);
