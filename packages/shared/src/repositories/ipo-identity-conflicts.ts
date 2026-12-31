// One definition of the two same-name separators, shared by the identity resolver and the
// repository's ambiguous-name hold (#1235: one concept, one definition).

// Requirement 3.9 / OD-70: a later corporate event of a listed company is its own record. A buyback is
// made by tender offer and BSE serves both as "OTB", so those two are one event.
const EVENT_OF_TYPE: Readonly<Record<string, string>> = {
  OFS: 'OFS',
  RIGHTS: 'RIGHTS',
  BUYBACK: 'BUYBACK_TENDER',
  TENDER: 'BUYBACK_TENDER',
  // Debt and trust units are their own offerings too: they never enter an IPO or FPO row.
  NCD: 'DEBT',
  BONDS: 'DEBT',
  // REIT and InvIT are one family: aggregators guess which from the name, so it never separates two records.
  INVITS: 'TRUST',
  REITS: 'TRUST',
};

const TRUST_TYPES: ReadonlySet<string> = new Set(['INVITS', 'REITS']);

// No source hands these out as a default, so a record carrying one has stated it.
const NEVER_ASSUMED: ReadonlySet<string> = new Set(['RIGHTS', 'BUYBACK', 'TENDER', 'NCD', 'BONDS']);

const trustType = (type: string | null | undefined) => (TRUST_TYPES.has(type ?? '') ? type : undefined);

/** The type to match on: `undefined` when the source only assumed it (the 'IPO' default). */
export function statedOfferingType(record: {
  offeringType?: string | null;
  offeringTypeExplicit?: boolean;
}): string | undefined {
  // `false`: the source only guessed the type (the old list readers read it out of the company name).
  if (record.offeringTypeExplicit === false) return undefined;
  const type = record.offeringType ?? undefined;
  return type && (record.offeringTypeExplicit === true || NEVER_ASSUMED.has(type)) ? type : undefined;
}

/**
 * True when the record and the row are different corporate events (or one is an event and the other
 * is not). IPO<->FPO reclassification keeps resolving to the same row (see
 * `guardSmeOfferingTypeAgainstFpo`). Either side unset means "no information", never a conflict,
 * except against a debt row: a record read as an IPO or FPO, even only by default, is a new offering.
 * A record read as a REIT or InvIT is compared by that reading. A trust row keeps taking an unstated IPO
 * record, because aggregators list REIT and InvIT issues as IPOs.
 */
export function offeringEventConflict(
  identityOfferingType: string | null | undefined,
  candidateOfferingType: string | null | undefined,
  detectedOfferingType?: string | null
): boolean {
  const recordType = identityOfferingType || trustType(detectedOfferingType);
  if (!recordType && EVENT_OF_TYPE[candidateOfferingType ?? ''] === 'DEBT') {
    return detectedOfferingType === 'IPO' || detectedOfferingType === 'FPO';
  }
  if (!recordType || !candidateOfferingType) {
    return false;
  }
  return (EVENT_OF_TYPE[recordType] ?? null) !== (EVENT_OF_TYPE[candidateOfferingType] ?? null);
}

/**
 * A REIT or InvIT record matching an IPO or FPO row: the row is probably the trust stored under the wrong
 * type, so the record is held for review rather than given a second page or written over the row.
 */
export function trustMeetsIpoRow(
  identityOfferingType: string | null | undefined,
  candidateOfferingType: string | null | undefined,
  detectedOfferingType?: string | null
): boolean {
  const recordType = identityOfferingType || trustType(detectedOfferingType);
  return TRUST_TYPES.has(recordType ?? '') && (candidateOfferingType === 'IPO' || candidateOfferingType === 'FPO');
}

/**
 * A record that states no type, facing several rows of one company: the rights, buyback and tender
 * rows step aside. They exist beside the IPO row and must not turn its identifier or name ambiguous.
 */
export function withoutLaterEventRows<T extends { offeringType?: string | null }>(
  rows: T[],
  identityOfferingType: string | null | undefined
): T[] {
  if (identityOfferingType) return rows;
  const others = rows.filter((r) => !NEVER_ASSUMED.has(r.offeringType ?? ''));
  return others.length > 0 ? others : rows;
}

/**
 * True when `identitySegment` and `candidateSegment` are both set and
 * disagree — the segment guard (T-403 item 3). Either side unset means "no
 * information", which is never treated as a mismatch.
 */
export function segmentsConflict(
  identitySegment: 'MAINBOARD' | 'SME' | null | undefined,
  candidateSegment: string | null | undefined
): boolean {
  return identitySegment != null && candidateSegment != null && identitySegment !== candidateSegment;
}
