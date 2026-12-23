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

/** Rule ids this module writes; only rows it wrote are closed by it. */
const OWN_RULE = /^(DOC_CHECK|DOC_HOLD|FIELD_RULE|WRITE_GATE):/;

// The offer for sale is read from more than one field, so it is not in the one-to-one map.
const OFS_FIELDS: ReadonlySet<string> = new Set(['ofs_amount_at_cap', 'ofs_amount']);

// An extractor field with no column is listed under its own name.
function targetOf(extractorField: string): { tableName: string; fieldName: string } {
  if (OFS_FIELDS.has(extractorField)) return { tableName: 'ipo_details', fieldName: 'ofsIssue' };
  const column = FILING_CLEARABLE_COLUMNS.find((c) => c.extractorField === extractorField);
  return column ? { tableName: column.tableName, fieldName: column.column } : { tableName: 'document', fieldName: extractorField };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value ?? null));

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
    const refusals = [...held];
    const accepted = new Set(written);
    for (const [name, field] of Object.entries(extraction.fields ?? {})) {
      const answer = field as { state?: string; refused_value?: unknown; check?: { name?: string; detail?: string } | null };
      const target = targetOf(name);
      if (answer.state === 'REFUSED') {
        refusals.push({
          ...target,
          ruleId: `DOC_CHECK:${answer.check?.name ?? 'no_check'}`,
          value: answer.refused_value,
          cause: answer.check?.detail ?? 'the reader refused the value',
        });
      } else if (answer.state === 'VALUE') {
        accepted.add(`${target.tableName}.${target.fieldName}`);
      }
    }
    const open = await repository.findUnresolvedForIPO(context.ipoId);
    const refused = new Set(refusals.map((r) => `${r.tableName}.${r.fieldName}`));
    const closed = new Set<string>();
    for (const row of open) {
      const key = `${row.tableName}.${row.fieldName}`;
      if (!OWN_RULE.test(row.ruleId) || closed.has(key) || refused.has(key) || !accepted.has(key)) continue;
      closed.add(key);
      await repository.markResolved(context.ipoId, row.tableName, row.fieldName, '');
    }
    const sha = context.sourceSha && /^[0-9a-f]{64}$/i.test(context.sourceSha) ? context.sourceSha : null;
    for (const r of refusals) {
      const value = text(r.value).slice(0, 2000);
      const known = open.some(
        (o) => o.tableName === r.tableName && o.fieldName === r.fieldName && o.ruleId === r.ruleId.slice(0, 100) && o.extractedValue === value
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
