/**
 * The exchange's investor category codes, in plain words. Only codes with a published meaning:
 * NSE circular NSE/CMTR/71354 (bidding categories) for FII, MF, IC, FI, OTH, CO, IND, NOH;
 * SEBI circular CIR/CFD/DIL/7/2010 (application form categories) for EMP and SHA.
 * A code not listed here is left out rather than guessed.
 */
const CATEGORY_NAMES = new Map<string, string>([
  ['FI', 'Banks and financial institutions'],
  ['IC', 'Insurance companies'],
  ['MF', 'Mutual funds'],
  ['FII', 'Foreign institutional investors'],
  ['OTH', 'Other qualified institutional buyers'],
  ['CO', 'Companies'],
  ['IND', 'Individuals'],
  ['NOH', 'Other non-institutional investors'],
  ['EMP', 'Eligible employees'],
  ['SHA', 'Eligible shareholders'],
]);

/** Writers store { codes: string[], original: string } (nse-api-client, nse-detail-fields). */
export function formatCategoryDetails(value: unknown): string | null {
  const stored = value && typeof value === 'object' ? (value as { codes?: unknown; original?: unknown }) : null;
  const raw = typeof value === 'string' ? [value] : Array.isArray(value) ? value : stored?.codes ?? [stored?.original];
  if (!Array.isArray(raw)) return null;
  const names = raw
    .filter((item): item is string => typeof item === 'string')
    .flatMap((item) => item.split(/,|\band\b/i))
    .map((token) => CATEGORY_NAMES.get(token.replace(/[^A-Za-z]/g, '').toUpperCase()))
    .filter((name): name is string => name !== undefined);
  return names.length > 0 ? [...new Set(names)].join(', ') : null;
}
