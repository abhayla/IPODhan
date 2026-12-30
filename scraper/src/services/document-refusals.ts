/**
 * Keeps every document value a check refused (document reading PR 1d), so the admin list can show it and
 * the IPO page can say "Not available yet" instead of "To be declared". Rows go to
 * `field_extraction_failures`: one open row per field, rule and value; closed once a value is accepted.
 * A miss is not recorded here: before the price band is announced a document rightly has nothing to read.
 */
import { FILING_CLEARABLE_COLUMNS } from './filing-clearable-columns.js';
import type { FilingExtraction, FilingPersisterDeps } from './filing-persister.js';
import type { ScraperSourceValue } from '@ipodhan/shared/repositories/field-extraction-failures-repository';
import logger from '../utils/logger.js';
import { REFUSAL_RULE, isFinalDocumentCause } from './final-document-refusals.js';
import { isFinalDocumentType } from './final-document-tables.js';

export interface DocumentRefusal {
  tableName: string;
  fieldName: string;
  ruleId: string;
  value: unknown;
  cause: string;
}

interface RefusalContext {
  ipoId: string;
  documentId?: string | null;
  sourceSha?: string | null;
  docType: string;
  source: ScraperSourceValue;
}

type Target = { tableName: string; fieldName: string };
const at = (tableName: string, fieldName: string): Target => ({ tableName, fieldName });
const ISSUE_SIZE = at('ipos', 'issueSize');
const OFS = [at('ipo_details', 'ofsIssue'), ISSUE_SIZE];
/** `ipo_valuation` columns one reader field fills: refused with it, in every pricing-event row. */
const valuation = (...columns: string[]) => columns.map((c) => at('ipo_valuation', c));
/** Reader fields whose column is not (only) in the one-to-one map. */
const COMBINED_FIELDS: Readonly<Record<string, readonly Target[]>> = {
  qib_pct: [at('ipo_details', 'allocationPct')],
  nii_pct: [at('ipo_details', 'allocationPct')],
  retail_pct: [at('ipo_details', 'allocationPct')],
  fresh_issue_amount: [ISSUE_SIZE],
  total_offer_amount_at_cap: [ISSUE_SIZE],
  ofs_amount_at_cap: OFS,
  ofs_amount: OFS,
  ofs_shares: [...OFS, ...valuation('ofsShares')],
  price_band_floor: valuation('priceFloor'),
  price_band_cap: valuation('priceCap'),
  shares_at_floor: valuation('sharesAtFloor', 'freshSharesAtFloor'),
  shares_at_cap: valuation('sharesAtCap', 'freshSharesAtCap'),
  total_offer_shares_at_floor: valuation('totalSharesAtFloor'),
  total_offer_shares_at_cap: valuation('totalSharesAtCap'),
  market_cap_at_floor: valuation('mcapAtFloor'),
  market_cap_at_cap: valuation('mcapAtCap'),
  promoter_group_holding_post_pct_at_floor: valuation('holdingPostPctAtFloor'),
  promoter_group_holding_post_pct_at_cap: valuation('holdingPostPctAtCap'),
  pe_at_floor: valuation('peAtFloor'),
  pe_at_cap: valuation('peAtCap'),
  weighted_average_ronw: valuation('ronwWeighted3y'),
  floor_multiple_of_face: valuation('faceValueMultipleFloor'),
  cap_multiple_of_face: valuation('faceValueMultipleCap'),
  issue_price_type: [at('ipo_details', 'issueType')],
  book_building_regulation: [at('ipo_details', 'issueType')],
  company_website: [at('ipos', 'companyWebsite')],
  bid_windows: [at('ipo_details', 'bidWindows')],
};

/** Fields whose refusals together make one combined column: it is not right while any of them is refused or missed. */
const ALLOCATION_FIELDS = ['qib_pct', 'nii_pct', 'retail_pct'] as const;
const ISSUE_SIZE_PARTS = ['ipo_details.freshIssue', 'ipo_details.ofsIssue'] as const;

// The field's column, then any derived or combined one. An extractor field with no column is listed under its own name.
export function targetsOf(extractorField: string): Target[] {
  const own = FILING_CLEARABLE_COLUMNS.find((c) => c.extractorField === extractorField);
  const all = [...(own ? [at(own.tableName, own.column)] : []), ...(COMBINED_FIELDS[extractorField] ?? [])];
  return all.length > 0 ? all : [at('document', extractorField)];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value ?? null));

/** Every refusal of one read: what the persister's checks held back, and what the reader itself refused. */
export function documentRefusals(extraction: Pick<FilingExtraction, 'fields'>, held: readonly DocumentRefusal[]): DocumentRefusal[] {
  const all = [...held];
  for (const [name, field] of Object.entries(extraction.fields ?? {})) {
    const answer = field as { state?: string; refused_value?: unknown; check?: { name?: string; detail?: string } | null };
    if (answer.state !== 'REFUSED') continue;
    for (const target of targetsOf(name)) {
      all.push({
        ...target,
        ruleId: `DOC_CHECK:${answer.check?.name ?? 'no_check'}`,
        value: answer.refused_value,
        cause: answer.check?.detail ?? 'the reader refused the value',
      });
    }
  }
  return all;
}

/** `written`: the `table.column` claims this document saved. Best effort: never fails the document write. */
export async function recordDocumentRefusals(
  repository: FilingPersisterDeps['fieldExtractionFailures'],
  extraction: Pick<FilingExtraction, 'fields'>,
  held: readonly DocumentRefusal[],
  context: RefusalContext,
  written: readonly string[]
): Promise<void> {
  if (!repository?.findUnresolvedForIPO) return;
  try {
    const refusals = documentRefusals(extraction, held);
    const accepted = new Set(written);
    for (const [name, field] of Object.entries(extraction.fields ?? {})) {
      if ((field as { state?: string }).state !== 'VALUE') continue;
      for (const target of targetsOf(name)) accepted.add(`${target.tableName}.${target.fieldName}`);
    }
    const final = isFinalDocumentType(context.docType);
    const open = await repository.findUnresolvedForIPO(context.ipoId);
    const refused = new Set(refusals.map((r) => `${r.tableName}.${r.fieldName}`));
    const closed = new Set<string>();
    // A combined column this read did not write stays refused while one of its parts does: the draft
    // would otherwise write its own total back (review 20261223-R-PR2138-2, W5).
    const saved = new Set(written);
    const partStillRefused = (key: string): boolean => {
      if (saved.has(key)) return false;
      if (key === 'ipos.issueSize') {
        return ISSUE_SIZE_PARTS.some(
          (part) => refused.has(part) || (!accepted.has(part) && open.some((o) => `${o.tableName}.${o.fieldName}` === part && REFUSAL_RULE.test(o.ruleId)))
        );
      }
      if (key === 'ipo_details.allocationPct') {
        return ALLOCATION_FIELDS.some((f) => {
          const answer = (extraction.fields as Record<string, { state?: string } | undefined> | undefined)?.[f];
          return answer !== undefined && answer.state !== 'VALUE';
        });
      }
      return false;
    };
    for (const row of open) {
      const key = `${row.tableName}.${row.fieldName}`;
      // A draft never closes what a final document was refused.
      if (!final && isFinalDocumentCause(row.cause)) continue;
      if (!REFUSAL_RULE.test(row.ruleId) || closed.has(key) || refused.has(key) || !accepted.has(key)) continue;
      if (isFinalDocumentCause(row.cause) && partStillRefused(key)) continue;
      closed.add(key);
      await repository.markResolved(context.ipoId, row.tableName, row.fieldName, '');
    }
    const sha = context.sourceSha && /^[0-9a-f]{64}$/i.test(context.sourceSha) ? context.sourceSha : null;
    for (const r of refusals) {
      const value = text(r.value).slice(0, 2000);
      const known = open.some(
        (o) => o.tableName === r.tableName && o.fieldName === r.fieldName && o.ruleId === r.ruleId.slice(0, 100) && o.extractedValue === value &&
          // A draft's row never stands in for the final document's.
          (!final || isFinalDocumentCause(o.cause))
      );
      if (known) continue;
      await repository.recordFailure({
        ipoId: context.ipoId,
        tableName: r.tableName,
        fieldName: r.fieldName.slice(0, 100),
        rowKey: '',
        documentId: context.documentId ?? null,
        documentSha256: sha,
        ruleId: r.ruleId.slice(0, 100),
        rankAttempted: context.source,
        extractedValue: value,
        cause: `${context.docType}: ${r.cause}`,
      });
    }
  } catch (error) {
    const inner = (error as { cause?: { message?: string; code?: string } } | undefined)?.cause;
    logger.error(
      {
        event: 'document-refusal-write-failed',
        ipoId: context.ipoId,
        causeMessage: inner?.message ?? (error as Error)?.message ?? 'unknown',
        causeCode: inner?.code ?? null,
      },
      '[document-refusals] could not record the values the checks refused'
    );
  }
}
