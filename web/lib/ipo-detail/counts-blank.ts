/**
 * Whether the category share counts are blank because the latest offer document prints [●] for them.
 * The reader's record comes from one document: a red herring's record says nothing once a prospectus
 * is on file (the prospectus prints the counts, even when we could not read them), and a draft's never counts.
 */
export function countsBlankInFiling(
  failures: ReadonlyArray<{ tableName: string; fieldName: string; ruleId: string; cause?: string | null }>,
  documents: ReadonlyArray<{ type: string }> | null | undefined
): boolean {
  const printedBlankIn = failures.flatMap((f) => {
    if (f.tableName !== 'ipo_details' || f.fieldName !== 'qibSharesOffered' || f.ruleId !== 'NOT_PRINTED') return [];
    const match = /^(RHP|PROSPECTUS) rsv_qib: category_counts_printed_blank$/.exec(f.cause ?? '');
    return match ? [match[1]] : [];
  });
  if (printedBlankIn.includes('PROSPECTUS')) return true;
  return printedBlankIn.includes('RHP') && !(documents ?? []).some((d) => d.type === 'PROSPECTUS');
}
