/**
 * OD-302: which field switches a document was read with. A document read while a field was off is read
 * again once it is on, without an extractor version bump. Pure.
 */
import { switchOn, type SwitchEnv } from '@ipodhan/shared/utils/slot-switches';
import { SHARE_FACT_SWITCHES } from './filing-share-facts.js';
import { TEXT_FACT_SWITCHES } from './filing-text-facts.js';
import { COMBINED_RECORD_SWITCH } from './filing-lm-combined.js';

const OFFER_DOCS = ['RHP', 'DRHP', 'PROSPECTUS'];
const FINAL_DOCS = ['RHP', 'PROSPECTUS'];
/** A draft writes neither (OD-322), so reading a stored draft again for them is waste. */
const NOT_FROM_A_DRAFT = new Set<string>([SHARE_FACT_SWITCHES.shareCounts, SHARE_FACT_SWITCHES.issueSizeShares, TEXT_FACT_SWITCHES.sellingShareholders]);

/** Each reader switch and the document types its reader takes. A new reader switch is added here. */
const READER_SWITCHES: ReadonlyArray<[name: string, types: readonly string[]]> = [
  ...[...Object.values(SHARE_FACT_SWITCHES), ...Object.values(TEXT_FACT_SWITCHES)].map(
    (name): [string, readonly string[]] => [name, NOT_FROM_A_DRAFT.has(name) ? FINAL_DOCS : OFFER_DOCS]
  ),
  ['ENABLE_DOC_PRE_IPO_PLACEMENT', ['RHP', 'PROSPECTUS']],
  [COMBINED_RECORD_SWITCH, ['PRICE_BAND_AD']],
];

/** The receipt value: the switches on now that reach this document type, sorted, comma separated. */
export function switchesReadWith(docType: string, env: SwitchEnv = process.env): string {
  const type = docType.toUpperCase();
  return READER_SWITCHES.filter(([name, types]) => types.includes(type) && switchOn(name, env))
    .map(([name]) => name)
    .sort()
    .join(',');
}

/** False when a switch that is on now was not on at the recorded read. */
export function readCoversSwitches(recorded: string | null | undefined, docType: string, env: SwitchEnv = process.env): boolean {
  const had = new Set((recorded ?? '').split(','));
  const now = switchesReadWith(docType, env);
  return now === '' || now.split(',').every((name) => had.has(name));
}
