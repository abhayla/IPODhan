/**
 * Document financial figures checked against a second website's table (plan section 3d).
 *
 * The document stays the source. The other site is only a witness: its number is never stored, and the most a
 * disagreement can do is leave the document value blank, behind `ENABLE_SECOND_SITE_HOLD` (default OFF).
 * Upcoming, open and closed IPOs, and listed ones for 30 days after listing (OD-293). Only statement money
 * figures read from our document are compared, never the ratios that older rows took from that site.
 */
import { RECENT_LISTING_DAYS } from '@ipodhan/shared/utils/final-figures';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import {
  readChittorgarhFinancialPeriods,
  type WitnessMetric,
  type WitnessTable,
} from '../scrapers/chittorgarh-detail-financials.js';
import logger from '../utils/logger.js';
import { financialStatementsRowKey } from './child-row-keys.js';
import { statementCell } from './final-document-figures.js';

export interface DocumentStatementRow extends Partial<Record<WitnessMetric, number | string | null>> {
  fiscalYear: number;
  basis: 'RESTATED' | 'STANDALONE';
  /** Set for a part-year column; a full year ends on 31 March of `fiscalYear`. */
  periodEnd?: string | null;
  unit: 'MILLION' | 'LAKH' | 'CRORE';
}

export interface SecondSiteCell {
  fiscalYear: number;
  basis: string;
  periodEnd: string;
  field: WitnessMetric;
  verdict: 'match' | 'mismatch' | 'unwitnessed';
  /** ₹ crore. */
  ours: number;
  theirs: number | null;
}

export interface SecondSiteResult {
  cells: SecondSiteCell[];
  /** Periods they print that are newer than anything our document gave. */
  newerPeriods: string[];
  witnessProblem?: string;
}

const FIELDS: readonly WitnessMetric[] = [
  'totalIncome',
  'ebitda',
  'pat',
  'netWorth',
  'totalAssets',
  'totalBorrowing',
  'reserves',
];

const TO_CRORE = { CRORE: 1, LAKH: 0.01, MILLION: 0.1 } as const;

/** The larger of 0.5% and ₹0.05 crore, the tolerance the reference-diff guard already uses for money. */
function agrees(ours: number, theirs: number): boolean {
  return Math.abs(ours - theirs) <= Math.max(Math.abs(theirs) * 0.005, 0.05) + 1e-9;
}

const isFullYear = (end: string) => end.endsWith('-03-31');

/**
 * Net worth is share capital plus reserves. A table that prints less net worth than reserves in any period
 * contradicts itself (swapped years, or another definition), so its net worth row witnesses nothing.
 */
function netWorthRowUnusable(table: Extract<WitnessTable, { periods: unknown }>): boolean {
  return table.periods.some(({ values: { netWorth, reserves } }) => {
    if (netWorth === undefined || reserves === undefined) return false;
    return netWorth < reserves && !agrees(netWorth, reserves);
  });
}

export function compareWithSecondSite(rows: DocumentStatementRow[], witness: WitnessTable): SecondSiteResult {
  const table = 'periods' in witness ? witness : null;
  const noNetWorth = table !== null && netWorthRowUnusable(table);
  const cells: SecondSiteCell[] = [];
  const ourEnds: string[] = [];
  for (const row of rows) {
    const periodEnd = row.periodEnd ?? `${row.fiscalYear}-03-31`;
    // Two columns with one end date cannot be told apart; neither is used.
    const columns = table?.periods.filter((p) => p.end === periodEnd) ?? [];
    // A standalone figure says nothing about a consolidated one. An unstated basis is compared.
    const basisClash = row.basis === 'STANDALONE' && table?.consolidated === true;
    const column = columns.length === 1 && !basisClash ? columns[0] : null;
    for (const field of FIELDS) {
      const raw = row[field];
      if (raw === null || raw === undefined || raw === '') continue;
      const ours = Math.round(Number(raw) * TO_CRORE[row.unit] * 100) / 100;
      if (!Number.isFinite(ours)) continue;
      const theirs = field === 'netWorth' && noNetWorth ? null : (column?.values[field] ?? null);
      const verdict = theirs === null ? 'unwitnessed' : agrees(ours, theirs) ? 'match' : 'mismatch';
      cells.push({ fiscalYear: row.fiscalYear, basis: row.basis, periodEnd, field, verdict, ours, theirs });
      ourEnds.push(periodEnd);
    }
  }

  // Their part-year column alone is no sign of a missing document: the document reader stores full years.
  // It counts only when we hold a part-year of our own to compare it with.
  const latestOurs = [...ourEnds].sort().at(-1);
  const hasPartYear = ourEnds.some((e) => !isFullYear(e));
  const newerPeriods = latestOurs
    ? (table?.periods ?? []).map((p) => p.end).filter((end) => end > latestOurs && (isFullYear(end) || hasPartYear))
    : [];

  return {
    cells,
    newerPeriods,
    ...('refused' in witness ? { witnessProblem: witness.refused } : {}),
    ...('absent' in witness ? { witnessProblem: 'the page prints no financial table' } : {}),
  };
}

export const SECOND_SITE_HELD = 'held blank';

export interface OpenSecondSiteFailure {
  tableName: string;
  fieldName: string;
  rowKey: string;
  ruleId: string;
  extractedValue?: string | null;
  cause?: string;
}

/** The second site prints this statement cell within 1% (OD-376's unit confirmation). */
export function secondSiteConfirms(
  witness: WitnessTable | null,
  cell: { periodEnd: string; basis: string; column: string; crore: number }
): boolean {
  if (!witness || !('periods' in witness)) return false;
  if (cell.basis === 'STANDALONE' && witness.consolidated === true) return false;
  const field = cell.column as WitnessMetric;
  if (!FIELDS.includes(field) || (field === 'netWorth' && netWorthRowUnusable(witness))) return false;
  const columns = witness.periods.filter((p) => p.end === cell.periodEnd);
  const theirs = columns.length === 1 ? columns[0].values[field] : undefined;
  return theirs !== undefined && Math.abs(cell.crore - theirs) <= Math.abs(theirs) * 0.01;
}

const statementKey = (fiscalYear: number, basis: string) => financialStatementsRowKey(fiscalYear, basis) ?? '';

export interface SecondSiteHoldOptions {
  enabled: boolean;
  ipo: SecondSiteSubject;
  /** Admin-locked columns keep what is stored. */
  protectedColumns?: ReadonlySet<string>;
  openFailures?: readonly OpenSecondSiteFailure[];
}

export interface SecondSiteSubject {
  status: string;
  listingDate?: string | Date | null;
  closeDate?: string | Date | null;
}

/** The window of OD-287: every stage up to listing, then 30 IST days. No date on a listed row counts as recent. */
export function secondSiteApplies(ipo: SecondSiteSubject, now: Date = new Date()): boolean {
  if (['UPCOMING', 'OPEN', 'CLOSED'].includes(ipo.status)) return true;
  if (ipo.status !== 'LISTED') return false;
  const since = ipo.listingDate ?? ipo.closeDate;
  if (!since) return true;
  const listed = since instanceof Date ? istDayIso(since) : since.slice(0, 10);
  return listed >= istDayIso(new Date(now.getTime() - RECENT_LISTING_DAYS * 86_400_000));
}

/** A listed mismatch still stands while their page cannot confirm the same figure: their silence clears nothing. */
function stillMismatched(cell: SecondSiteCell, open: readonly OpenSecondSiteFailure[]): boolean {
  return (
    cell.verdict === 'unwitnessed' &&
    open.some(
      (f) =>
        f.ruleId === 'SECOND_SITE_MISMATCH' &&
        f.tableName === 'financial_statements' &&
        f.fieldName === cell.field &&
        f.rowKey === statementKey(cell.fiscalYear, cell.basis) &&
        f.extractedValue === String(cell.ours)
    )
  );
}

/** Blank the mismatched values of this one statement row. Returns the row untouched unless the switch is on. */
export function applySecondSiteHold<T extends Record<string, unknown>>(
  statementRow: T,
  cells: SecondSiteCell[],
  options: SecondSiteHoldOptions
): { row: T; held: WitnessMetric[] } {
  if (!options.enabled || !secondSiteApplies(options.ipo)) return { row: statementRow, held: [] };
  const held = cells
    .filter(
      (c) =>
        (c.verdict === 'mismatch' || stillMismatched(c, options.openFailures ?? [])) &&
        c.fiscalYear === statementRow.fiscalYear &&
        c.basis === statementRow.basis &&
        !options.protectedColumns?.has(c.field)
    )
    .map((c) => c.field);
  return { row: { ...statementRow, ...Object.fromEntries(held.map((f) => [f, null])) }, held };
}

const present = (row: object) => Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined));

/**
 * One document's check: every statement write passes through `hold`, so a figure the second site
 * contradicts is never stored, whichever step writes it. `rows` is what the findings are judged on.
 */
export function createSecondSiteCheck(args: {
  witness: WitnessTable;
  open: readonly OpenSecondSiteFailure[];
  enabled: boolean;
  ipo: SecondSiteSubject;
}) {
  /** As the document gave them, before any hold. */
  const given = new Map<string, DocumentStatementRow>();
  const heldCells = new Set<string>();
  return {
    witness: args.witness,
    /** `rowKey|column` cells blanked by this run. */
    heldCells,
    /** `periodEnd` is the stored row's, used where this write does not name one. */
    hold<T extends Record<string, unknown>>(
      row: T,
      protectedColumns?: ReadonlySet<string>,
      periodEnd?: string | null
    ): { row: T; held: WitnessMetric[] } {
      const key = statementKey(row.fiscalYear as number, row.basis as string);
      const merged = { periodEnd, ...given.get(key), ...present(row) } as unknown as DocumentStatementRow;
      given.set(key, merged);
      const out = applySecondSiteHold(row, compareWithSecondSite([merged], args.witness).cells, {
        enabled: args.enabled,
        ipo: args.ipo,
        protectedColumns,
        openFailures: args.open,
      });
      for (const field of out.held) heldCells.add(statementCell(key, field));
      return out;
    },
    /** The stored rows with this document's own figures laid over them, held ones included. */
    rows(stored: readonly DocumentStatementRow[]): DocumentStatementRow[] {
      const all = new Map(stored.map((r) => [statementKey(r.fiscalYear, r.basis), r]));
      for (const [key, row] of given) all.set(key, { ...all.get(key), ...row });
      return [...all.values()];
    },
  };
}

export type SecondSiteCheck = ReturnType<typeof createSecondSiteCheck>;

export interface SecondSiteFinding {
  tableName: 'financial_statements';
  fieldName: string;
  rowKey: string;
  ruleId: 'SECOND_SITE_MISMATCH' | 'NEWER_DOCUMENT_MISSING' | 'SECOND_SITE_UNWITNESSED';
  extractedValue: string | null;
  cause: string;
}

/** The document page a compared value was read from, where known. */
export type SecondSitePageOf = (cell: SecondSiteCell) => number | null | undefined;

/** What the nightly list is told. */
export function secondSiteFindings(
  result: SecondSiteResult,
  pageOf: SecondSitePageOf
): SecondSiteFinding[] {
  const findings: SecondSiteFinding[] = result.cells
    .filter((c) => c.verdict === 'mismatch')
    .map((c) => ({
      tableName: 'financial_statements',
      fieldName: c.field,
      rowKey: financialStatementsRowKey(c.fiscalYear, c.basis) ?? '',
      ruleId: 'SECOND_SITE_MISMATCH',
      extractedValue: String(c.ours),
      cause:
        `document ${c.ours} vs second site ${c.theirs} (Rs crore), period ending ${c.periodEnd}, ` +
        `document page ${pageOf(c) ?? 'not recorded'}`,
    }));
  const whole = (ruleId: SecondSiteFinding['ruleId'], fieldName: string, cause: string): SecondSiteFinding => ({
    tableName: 'financial_statements',
    fieldName,
    rowKey: '',
    ruleId,
    extractedValue: null,
    cause,
  });
  if (result.newerPeriods.length > 0) {
    findings.push(
      whole(
        'NEWER_DOCUMENT_MISSING',
        'newer_periods',
        `second site prints newer periods than our document: ${result.newerPeriods.join(', ')}`
      )
    );
  }
  const unwitnessed = result.cells.filter((c) => c.verdict === 'unwitnessed');
  if (unwitnessed.length > 0) {
    const why = result.witnessProblem ? ` (${result.witnessProblem})` : '';
    findings.push(
      whole(
        'SECOND_SITE_UNWITNESSED',
        'unwitnessed',
        `no second-site value${why}: ${unwitnessed.map((c) => `FY${c.fiscalYear} ${c.field}`).join(', ')}`
      )
    );
  }
  return findings;
}

/** The second site's table for this IPO, or null when the check does not apply (status, or no page link). */
export async function loadWitness(
  ipo: SecondSiteSubject & { verifierUrl?: string | null },
  fetchHtml: (url: string) => Promise<string>
): Promise<WitnessTable | null> {
  const url = ipo.verifierUrl ?? '';
  if (!secondSiteApplies(ipo) || !/^https:\/\/www\.chittorgarh\.com\/ipo\//.test(url)) return null;
  try {
    return readChittorgarhFinancialPeriods(await fetchHtml(url));
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
}

const OUR_RULES: ReadonlySet<string> = new Set(['SECOND_SITE_MISMATCH', 'NEWER_DOCUMENT_MISSING', 'SECOND_SITE_UNWITNESSED']);

export interface SecondSiteFailureStore {
  recordFailure(input: SecondSiteFinding & Record<string, unknown>): Promise<unknown>;
  markResolved(ipoId: string, tableName: string, fieldName: string, rowKey: string, ruleId?: string): Promise<unknown>;
  findUnresolvedForIPO?(ipoId: string): Promise<OpenSecondSiteFailure[]>;
}

const findingKey = (f: { ruleId: string; fieldName: string; rowKey: string }) => `${f.ruleId}|${f.fieldName}|${f.rowKey}`;

/**
 * Bring the nightly list up to this check's answer, one open row per finding. A mismatch is closed when the
 * value now agrees, or when we no longer store it (other than because it was held); an unreadable page
 * closes nothing. Best effort: a failure to write the list never fails the persist.
 */
export async function recordSecondSiteFindings(args: {
  store: SecondSiteFailureStore;
  ipoId: string;
  documentId: string | null;
  documentSha256: string | null;
  rankAttempted: string;
  result: SecondSiteResult;
  pageOf: SecondSitePageOf;
  /** `year:basis` of every statement row that exists. */
  presentRowKeys: ReadonlySet<string>;
  heldCells: ReadonlySet<string>;
}): Promise<void> {
  const { store, ipoId, result, heldCells } = args;
  try {
    const open = ((await store.findUnresolvedForIPO?.(ipoId)) ?? []).filter(
      (f) => f.tableName === 'financial_statements' && OUR_RULES.has(f.ruleId)
    );
    const held = (f: { rowKey: string; fieldName: string }) => heldCells.has(statementCell(f.rowKey, f.fieldName));
    const marked = (cause: string) => (cause.includes(SECOND_SITE_HELD) ? cause : `${cause}; ${SECOND_SITE_HELD}`);
    const findings = new Map(
      secondSiteFindings(result, args.pageOf).map((f) => [
        findingKey(f),
        f.ruleId === 'SECOND_SITE_MISMATCH' && held(f) ? { ...f, cause: marked(f.cause) } : f,
      ])
    );
    // A value held on an earlier mismatch, with their page silent today, must stay known as held.
    for (const f of open) {
      if (f.ruleId !== 'SECOND_SITE_MISMATCH' || findings.has(findingKey(f)) || !held(f)) continue;
      findings.set(findingKey(f), {
        tableName: 'financial_statements',
        fieldName: f.fieldName,
        rowKey: f.rowKey,
        ruleId: 'SECOND_SITE_MISMATCH',
        extractedValue: f.extractedValue ?? null,
        cause: marked(f.cause ?? 'mismatch with the second site'),
      });
    }

    const cells = new Map(result.cells.map((c) => [`${c.field}|${statementKey(c.fiscalYear, c.basis)}`, c.verdict]));
    // Newest first: only the latest open row of a finding decides.
    const seen = new Set<string>();
    const unchanged = new Set<string>();
    for (const f of open) {
      const key = findingKey(f);
      if (seen.has(key)) continue;
      seen.add(key);
      const next = findings.get(key);
      if (next && next.cause === f.cause) {
        unchanged.add(key);
        continue;
      }
      if (!next) {
        if (result.witnessProblem) continue;
        if (f.ruleId === 'SECOND_SITE_MISMATCH') {
          const verdict = cells.get(`${f.fieldName}|${f.rowKey}`);
          const heldBlank = f.cause?.includes(SECOND_SITE_HELD) && args.presentRowKeys.has(f.rowKey);
          if (verdict === 'unwitnessed' || (verdict === undefined && heldBlank)) continue;
        }
      }
      await store.markResolved(ipoId, f.tableName, f.fieldName, f.rowKey, f.ruleId);
    }

    for (const [key, finding] of findings) {
      if (unchanged.has(key)) continue;
      await store.recordFailure({
        ...finding,
        ipoId,
        documentId: args.documentId,
        documentSha256: args.documentSha256,
        rankAttempted: args.rankAttempted,
      });
    }
  } catch (error) {
    const inner = (error as { cause?: { message?: string; code?: string } } | undefined)?.cause;
    logger.error(
      {
        event: 'second-site-findings-write-failed',
        ipoId,
        causeMessage: inner?.message ?? (error as Error)?.message ?? 'unknown',
        causeCode: inner?.code ?? null,
      },
      '[FilingPersister] could not list the second-site cross-check'
    );
  }
}
