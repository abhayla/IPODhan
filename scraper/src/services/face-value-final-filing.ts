/**
 * OD-338: the face value printed in a final filing (RHP or prospectus) ranks above the price band
 * advertisement's. An advertisement is often a scan; the filing prints the figure in its text layer.
 */
const FINAL_FILING_TYPES: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);

/** A text read off a final filing is never held back by what an advertisement or a website stored first. */
export function faceValueFromFinalFiling(column: string, docType: string, sourceText: string | null | undefined): boolean {
  return column === 'faceValue' && FINAL_FILING_TYPES.has(docType) && sourceText === 'TEXT';
}

/** The final filing's text-read face value that an advertisement's `incoming` value contradicts, else null. */
export function filingFaceValueAgainst(
  incoming: unknown,
  textReceipts: ReadonlyArray<{ value: string; document: { docType: string } }>
): string | null {
  const read = textReceipts.filter((r) => FINAL_FILING_TYPES.has(r.document.docType));
  return read.find((r) => Number(r.value) !== Number(incoming))?.value ?? null;
}
