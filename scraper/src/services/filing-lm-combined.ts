/**
 * E-lm-combined-track-record (D88): the advert's one track record figure for ALL of an IPO's lead
 * managers together (scripts/lm_combined_record.py). Pure. Off unless its switch is on (`switchOn`, OD-302).
 */
import { gateNewFields } from '@ipodhan/shared/write-path';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import { switchOn } from '@ipodhan/shared/utils/slot-switches';
import type { ExtractedField } from './filing-persister';

export const COMBINED_RECORD_SWITCH = 'ENABLE_DOC_LM_COMBINED_RECORD';
export const combinedRecordSwitch = (env: NodeJS.ProcessEnv = process.env): boolean => switchOn(COMBINED_RECORD_SWITCH, env);

export interface CombinedRecord {
  issues: number;
  closedBelow: number;
  period: string;
  quote: string;
  /** Counted from 1. */
  page: number;
}

export interface CombinedRecordInput {
  fields: Readonly<Record<string, ExtractedField>>;
  docType: 'RHP' | 'DRHP' | 'PROSPECTUS' | 'PRICE_BAND_AD';
  /** The lead managers the IPO holds, which the page lists. */
  heldLeadManagers: readonly string[] | null;
  enabled: boolean;
  today: string;
}

export function combinedRecordFromExtraction(input: CombinedRecordInput): { record: CombinedRecord | null; refused: string[] } {
  const out: { record: CombinedRecord | null; refused: string[] } = { record: null, refused: [] };
  if (!input.enabled || input.docType !== 'PRICE_BAND_AD') return out;
  const f = input.fields.brlm_combined_record;
  if (!f?.check?.passed || !f.value || typeof f.page !== 'number') return out;

  // "All together" is only true to the reader when the page lists the same managers the advert means.
  const held = new Set((input.heldLeadManagers ?? []).map((n) => rowKeyForName(n)));
  const printed = input.fields.lead_managers?.check?.passed ? input.fields.lead_managers.value : null;
  if (held.size < 2) return out;
  if (Array.isArray(printed) && !printed.every((n) => held.has(rowKeyForName(String(n))))) return out;

  // The extractor counts pages from 0.
  const value = { ...(f.value as Omit<CombinedRecord, 'page'>), page: f.page + 1 };
  const verdict = gateNewFields({
    door: 'filing-lm-combined',
    source: 'ADVERT',
    // Only the printed counts are checked against the quote; a printed "nil" is not a digit to find.
    cells: {
      lead_managers_combined_record: {
        status: 'STATED',
        value: { issues: value.issues, ...(value.closedBelow > 0 && { closedBelow: value.closedBelow }) },
        quote: value.quote,
        page: value.page,
      },
    },
    today: input.today,
  }).lead_managers_combined_record;
  if (verdict?.ok) out.record = value;
  else out.refused.push(...(verdict?.issues ?? []).map((i) => i.message));
  return out;
}
