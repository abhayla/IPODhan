import { fileAdminClaim, type AdminClaimDb, type AdminClaimInput, type AdminClaimTally } from '@ipodhan/shared/write-path';

export interface ManualEntryValues {
  lotSize?: number;
  priceRangeMin?: number;
  priceRangeMax?: number;
  notes?: string;
}

// One claim per field, each under its own tool name: the shared upsert keeps one row per
// (IPO, tool) and replaces its whole field set, so a later entry for another field must not
// overwrite an earlier one.
export function buildManualEntryClaims(ipoId: string, entry: ManualEntryValues, now: Date): AdminClaimInput[] {
  const reason = `Entered by hand by the operator${entry.notes ? `: ${entry.notes}` : ' (no note given)'}`;
  const one = (field: string, value: number | undefined): AdminClaimInput[] =>
    value === undefined ? [] : [{ ipoId, toolName: `manual-data-entry-helper.${field}`, now, fields: { [field]: { value, reason } } }];
  return [...one('lot_size', entry.lotSize), ...one('price_min', entry.priceRangeMin), ...one('price_max', entry.priceRangeMax)];
}

/** Files every claim of one entry and records each result under the company name. Returns the claims' problems. */
export async function fileManualEntryClaims(
  db: AdminClaimDb,
  ipoId: string,
  companyName: string,
  entry: ManualEntryValues,
  now: Date,
  tally: AdminClaimTally
): Promise<string[]> {
  const problems: string[] = [];
  for (const input of buildManualEntryClaims(ipoId, entry, now)) {
    const problem = tally.record(`${companyName} ${input.toolName}`, await fileAdminClaim(db, input, { dryRun: false }));
    if (problem) problems.push(`${input.toolName} ${problem}`);
  }
  return problems;
}
