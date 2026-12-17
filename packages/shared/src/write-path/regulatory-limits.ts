// D37: regulatory limits are dated rows read from the regulatory_limits table, never constants in
// code. Only a verified row may REJECT; an unverified row only FLAGs.
export interface RegulatoryLimitRow {
  ruleKey: string;
  segment: 'ALL' | 'MAINBOARD' | 'SME';
  value: Record<string, number>;
  effectiveFrom: string | null; // null = in force in the text read, start date not verified
  effectiveTo: string | null; // exclusive
  verified: boolean;
  source: string;
}

// The row in force on `onDate` for this rule: the exact segment wins over ALL, the latest start wins.
export function activeLimit(
  rows: readonly RegulatoryLimitRow[],
  ruleKey: string,
  segment: 'MAINBOARD' | 'SME' | null,
  onDate: string | null,
): RegulatoryLimitRow | null {
  const inForce = rows.filter(
    (r) =>
      r.ruleKey === ruleKey &&
      (r.segment === 'ALL' || r.segment === segment) &&
      (!r.effectiveFrom || (onDate !== null && r.effectiveFrom <= onDate)) &&
      (!r.effectiveTo || (onDate !== null && onDate < r.effectiveTo)),
  );
  inForce.sort((a, b) => Number(b.segment === segment) - Number(a.segment === segment) || (b.effectiveFrom ?? '').localeCompare(a.effectiveFrom ?? ''));
  return inForce[0] ?? null;
}
