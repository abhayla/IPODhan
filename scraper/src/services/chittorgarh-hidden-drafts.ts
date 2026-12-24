/**
 * OD-306: which stored figures are a draft's and hidden on the page, so the checked Chittorgarh fill may replace
 * them. What is hidden is the page's own rule (`final-figures`, OD-281/287); pure.
 */
import {
  FINANCIAL_DATA_FIGURE_COLUMNS,
  STATEMENT_FIGURE_COLUMNS,
  gateFinancialData,
  gateStatements,
  type FigureEvidence,
} from '@ipodhan/shared/utils/final-figures';
import { provenanceKey } from './chittorgarh-value-fill-plan.js';

export interface CellSource {
  source: string;
  /** `data_lineage.docType`: which document the DRHP-source writer read. */
  docType: string | null;
}

/** The fill reads only open, upcoming and just-closed IPOs: all inside the window where unproven figures hide. */
const IN_WINDOW = { status: 'CLOSED' } as const;

const present = (v: unknown): boolean => v !== null && v !== undefined && v !== '';
const amount = (v: unknown): number => Math.round(Number(v) * 100);

export function hiddenDraftCells(input: {
  statements: ReadonlyArray<{ fiscalYear: number; basis: string }>;
  financialData: Readonly<Record<string, unknown>> | null;
  evidence: FigureEvidence;
  sources: ReadonlyMap<string, CellSource>;
}): Set<string> {
  const out = new Set<string>();
  const { evidence } = input;
  const add = (table: string, rowKey: string, column: string, value: unknown) => {
    const key = provenanceKey(table, rowKey, column);
    const from = input.sources.get(key);
    const draftPrinted = evidence.receipts.some(
      (r) => r.tableName === table && r.rowKey === rowKey && r.fieldName === column && r.docType === 'DRHP' && amount(r.value) === amount(value)
    );
    // Hidden and printed by no other document. An exchange's or an admin's value is never a draft's; a
    // document-sourced one is a draft's only when a record says so.
    if (!from || (from.source === 'DRHP' && (draftPrinted || from.docType === 'DRHP'))) out.add(key);
  };
  const gated = gateStatements(IN_WINDOW, input.statements, evidence);
  input.statements.forEach((row, i) => {
    for (const column of STATEMENT_FIGURE_COLUMNS) {
      const value = (row as unknown as Record<string, unknown>)[column];
      if (present(value) && !present((gated[i] as unknown as Record<string, unknown>)[column])) {
        add('financial_statements', `${row.fiscalYear}:${row.basis}`, column, value);
      }
    }
  });
  const data = gateFinancialData(IN_WINDOW, input.financialData, evidence) as Record<string, unknown> | null;
  for (const column of FINANCIAL_DATA_FIGURE_COLUMNS) {
    const value = input.financialData?.[column];
    if (present(value) && !present(data?.[column])) add('financial_data', '', column, value);
  }
  return out;
}
