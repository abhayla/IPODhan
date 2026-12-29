/**
 * E-roe-tile-blank: a stored ROE or RoNW is shown only when a current offer document printed that very
 * figure to a reader that refuses pro forma tables. Older reads stored some from them (Integris Medtech
 * FY25 ROE 4.45, restated 5.35), and those stay blank until the document is read again.
 */
export const RETURNS_READER_SINCE = 'extract_filing.py@2026-12-24j';

/**
 * A return receipt whose file has since been replaced at its address, and whose new bytes are not yet
 * read (`document_field_receipts.source_text`, 8 characters). The older figure stays until then; a
 * read of the new bytes that does not pass removes it.
 */
export const REPLACED_BYTES_MARK = 'replaced';

export interface ReturnProof {
  rowKey: string;
  fieldName: string;
  value: string | null;
}

interface ReturnRow {
  fiscalYear: number;
  basis: string;
  roe?: string | null;
  ronw?: string | null;
}

/** `adminHeld` as `final-figures` names it: what an admin holds is theirs and needs no document. */
export function withProvenReturns<T extends ReturnRow>(
  rows: readonly T[],
  proofs: readonly ReturnProof[],
  adminHeld: ReadonlySet<string> = new Set()
): T[] {
  return rows.map((row) => {
    const rowKey = `${row.fiscalYear}:${row.basis}`;
    const kept = (field: 'roe' | 'ronw'): string | null => {
      const stored = row[field];
      if (stored === null || stored === undefined) return null;
      if (adminHeld.has('financial_statements.*') || adminHeld.has(`financial_statements.${field}`)) return stored;
      const proven = proofs.some(
        (p) => p.rowKey === rowKey && p.fieldName === field && p.value !== null && Number(p.value) === Number(stored)
      );
      return proven ? stored : null;
    };
    return { ...row, roe: kept('roe'), ronw: kept('ronw') };
  });
}
