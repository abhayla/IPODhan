/**
 * Anchor-report persister (walk step G4, W-51).
 *
 * The anchor allocation report parser (anchor-investors-scraper.ts) has existed
 * since 8cdde82d with no consumer. This is the write half: it runs the parser,
 * puts the result through arithmetic gates, and persists through
 * data-persister.createAnchorInvestors — never a direct Drizzle write.
 *
 * WHY GATES: the report is read out of a scanned PDF via OCR, so investor NAMES
 * arrive garbled and a mis-read digit in the shares column is entirely possible.
 * The numbers are checkable against each other (the rows must sum to the printed
 * totals), so a filing whose own arithmetic does not close is not persisted at
 * all — a half-right anchor book is worse than none.
 *
 * WHOLE NAMES (E-anchor-names-cut): a name read from its own ruled cell is the printed name and replaces the
 * stored one. Any other read keeps the stored name of the row. A name that visibly starts or stops part-way is
 * written blank, with the row's figures kept, and the page says why.
 *
 * NAME CONFIDENCE (W-81): anchor_investors has no name-confidence column, and
 * `investor_list` is typed jsonb (IndividualInvestor[]) that the web layer
 * reads, so there is nowhere to mark ONE name as untrusted without inventing a
 * field. A garbled name is therefore stored AS-IS - but only while the filing
 * as a whole reads cleanly. When MORE THAN `NAME_QUALITY_FLOOR` of the rows
 * fail `isLowConfidenceName` (blank names included), the read itself is broken,
 * not one row, and the WHOLE write is refused: the DEEPA report published
 * "OSWAL OT] LAL FINVEST N4 LI I\4ITE D" and a blank name to the live page,
 * which is worse for a reader than an absent anchor table.
 */

import { gateNewFieldWrite } from '@ipodhan/shared/write-path';
import { scraperWriteBlocked, type ScraperWriteBlockFacts } from '@ipodhan/shared/services/scraper-write-block';
import type { AnchorInvestorData } from '../scrapers/anchor-investors-scraper.js';
import { createAnchorInvestors } from './data-persister.js';
import { recordLiveStep } from './step-ledger-recorders.js';
import logger from '../utils/logger.js';
import { FEATURE_FLAGS } from '../config/feature-flags.js';
import { anchorInvestorsRowKey } from './child-row-keys.js';
import {
  createChildRowNoter,
  type UnresolvedNoterFieldSources,
  type UnresolvedNoterSource,
} from './child-row-unresolved-noter.js';
import type {
  ChildConsolidationTable,
  ChildRowInput,
  ConsolidatedChildRowsResult,
} from './data-consolidation-orchestrator.js';

/**
 * The consolidation source rank for an anchor allocation report. `DRHP` is what
 * `scraperSourceForDocType` returns for every filing doc type and what this
 * persister already passes to the admin protection gate — stated once here so
 * the two calls cannot drift apart.
 */
const ANCHOR_SOURCE: UnresolvedNoterSource = 'DRHP';
const ANCHOR_DOC_TYPE = 'ANCHOR_ALLOCATION_REPORT';

export interface AnchorPersistOptions {
  companyName: string;
  /** false (default) runs every gate and reports the plan without writing. */
  apply?: boolean;
}

export interface AnchorPersisterDeps {
  /** scrapeAnchorInvestors from anchor-investors-scraper, injected for tests. */
  scrapeAnchorReport: (ipoId: string, companyName: string) => Promise<AnchorInvestorData | null>;
  anchorInvestorRepository: unknown;
  /**
   * Reads the `ipos` row so this door can honour `ipos.scraper_locked`, the
   * admin "hands off this row" flag. REQUIRED, not optional: the filing
   * persister refuses a locked IPO outright, but the anchor path wrote straight
   * past the flag, so `--doc-type ANCHOR_ALLOCATION_REPORT` was a hole in the
   * lock. Typing it as required means a caller cannot re-open that hole by
   * simply forgetting a dependency.
   */
  ipoRepository: {
    findById(id: string): Promise<({ companyName?: string } & ScraperWriteBlockFacts) | null>;
  };
  /** Overridable only so a test can assert the payload without a database. */
  persist?: typeof createAnchorInvestors;
  /**
   * The admin field-protection gate. `anchor_investors` is an admin-editable
   * table (web/lib/admin/table-map-generator.ts), so a hand-corrected total
   * must survive a re-run of this persister — it did not, because this path
   * called createAnchorInvestors directly with no gate at all.
   *
   * Whole-row semantics, like the other replace-style writes: createAnchorInvestors
   * rewrites every column of the single anchor row, so a protected field cannot
   * be preserved through a partial write. If ANY field is protected the write is
   * refused outright.
   */
  protectionFilter?: (
    ipoId: string,
    tableName: string,
    data: Record<string, unknown>,
    scraperName: string
  ) => Promise<{ filtered: Record<string, unknown> }>;
  /**
   * Item 1 slice s7c — `DataConsolidationOrchestrator`, narrowed to the one
   * method this module calls, so `anchor_investors` files provenance like the
   * other seven child tables of the item-1 contract.
   *
   * Optional, unlike the filing persister's (which is REQUIRED since F-101):
   * this persister's only production caller is `runAnchorAutoPersist`, which
   * threads the filing door's already-built deps, and the manual CLI door
   * builds its deps elsewhere. An absent consolidator under an ON flag is not
   * silent — it writes the row and files the `unresolved:` marker, exactly as
   * the filing persister's own fallback branch does.
   */
  childRowConsolidator?: {
    consolidatedUpsertChildRows(
      ipoId: string,
      tableName: ChildConsolidationTable,
      rows: ChildRowInput[],
      source: string,
      docType?: string
    ): Promise<ConsolidatedChildRowsResult>;
  };
  /** Where the `unresolved:` provenance marker is filed. */
  fieldSources?: UnresolvedNoterFieldSources;
}

/**
 * WHY this exists (W-142). The auto-persist door must map an anchor refusal to
 * an HONEST `documents.extraction_status`: a name-quality/blank-name refusal is
 * MANUAL_REVIEW (a human must look at the scan), while an arithmetic or
 * protection refusal is a retryable FAILED. Both arrive as prose in
 * `refusedReason`, and matching on that prose would silently re-classify every
 * refusal the day someone rewords a message. The kind is therefore stated
 * structurally, at each refusal site, and `refusedReason` stays the human text.
 */
export type AnchorRefusalKind =
  | 'ipo_missing'
  | 'scraper_write_blocked'
  | 'no_report'
  | 'arithmetic'
  | 'blank_names'
  | 'name_quality'
  | 'protected_field'
  | 'field_check';

export interface AnchorPersistSummary {
  written: number;
  investorsWritten: number;
  totals: { shares: number; amountCrore: number; count: number } | null;
  /** Every gate, in order, with its verdict — the audit trail for a refusal. */
  checks: AnchorCheck[];
  /**
   * Gates whose printed counterpart the scan could not read.
   *
   * A name here does NOT imply the run succeeded, and this list can be
   * non-empty alongside a non-null `refusedReason`. Three ways that happens:
   * the parser's own cross-checks did not both pass (then every not-checkable
   * gate is itself a failure and the run is refused); a DIFFERENT gate failed
   * (a date, or a readable printed total that disagrees); or the write was
   * refused later by admin field protection. Read `refusedReason` for the
   * verdict and this list only for which reconciliations were unavailable.
   */
  notCheckable: string[];
  /**
   * Item 1 slice s7c. Present ONLY when child-row consolidation ran and could
   * not resolve the row (no consolidator injected, the consolidator threw, or
   * it skipped the row). The anchor row itself is still written in every one of
   * those cases; this reports that its provenance is a marker, not a resolution.
   */
  unresolvedChildRows?: string[];
  /**
   * #648: how many of this call's own `unresolved:<reason>` marker writes
   * themselves failed to reach `field_sources` — see the identical field on
   * `PersistFilingSummary` in `filing-persister.ts`. 0/absent when nothing failed.
   */
  markerWriteFailed?: number;
  /** Populated only when a gate failed; the run wrote nothing. */
  refusedReason: string | null;
  /** W-142: which gate refused, stated structurally — never parsed out of `refusedReason`. */
  refusedKind: AnchorRefusalKind | null;
  /** Names the OCR could not read cleanly. No column exists for this. */
  lowConfidenceNames: string[];
  /**
   * Investor rows written with a blank name: nothing was read, or what was read
   * is visibly a fragment. The row's shares and amount passed the sum gates
   * (names are not an arithmetic gate by design), so the row is kept.
   */
  skippedBlankNames: number;
  applied: boolean;
}

/** Printed and summed crore totals agree when within this many crore. */
const AMOUNT_TOLERANCE_CRORE = 0.01;

/**
 * Short tokens (<=2 letters) legitimately appearing in real entity names —
 * country/currency/legal-form abbreviations. A short token in this list does
 * not count toward the "run of OCR-shrapnel tokens" signal below.
 */
const SHORT_TOKEN_ALLOWLIST = new Set([
  'OF', '&', 'AND', 'CO', 'LTD', 'PTE', 'PLC', 'LP', 'LLC', 'LLP', 'SA', 'AG', 'NV', 'BV', 'SE',
  'AB', 'AS', 'OY', 'KK', 'DE', 'LA', 'LE', 'DU', 'ON', 'IN', 'TO', 'BY', 'UK', 'US', 'UAE', 'ODI',
  'FPI', 'FII', 'MF', 'IT', 'II', 'III', 'IV', 'VI', 'PE', 'VC', 'HK', 'SG', 'CH',
]);

/** The minimum consecutive run of non-allow-listed 1-2 letter tokens that reads as
 * OCR shrapnel rather than a real short-form name (W-89b: a run of 4 single
 * letters was the old bar; word-fragment shrapnel is often 1-2 letters, not
 * always exactly 1, so the run is measured on token length <= 2). */
const SHRAPNEL_RUN_THRESHOLD = 4;

/**
 * A name is low-confidence when OCR left it with characters no registered
 * investor name contains, too short to be a real entity name, or shaped like
 * word-fragment shrapnel (W-89b): a run of short OCR-split tokens, a lone
 * "0"/"1" standing in for a misread "O"/"I" between two words, too few real
 * words to be an entity name, or a dangling "SERIES" with no identifier after
 * it. "... Investment Account" and "... Collection Account" are whole names.
 */
export function isLowConfidenceName(name: string): boolean {
  const n = (name || '').trim();
  if (n.length < 4) return true;
  if (/[^A-Za-z0-9 .,&()'\/-]/.test(n)) return true;
  // A digit welded into an alphabetic word is the classic OCR substitution
  // ("G1oba1", "M0rgan", "Vant4ge"). Real entity names never do this, while
  // legitimate digits in a name stand alone ("Fund 2 Ltd").
  if (/[A-Za-z]\d|\d[A-Za-z]/.test(n)) return true;

  const tokens = n.split(/\s+/).filter(Boolean);

  // A run of short (<=2 letter) tokens is OCR letter/word shrapnel
  // ("M OTI LA FI NV E ST LI M ITE D", "GI RI K M"), not a real name — unless
  // most of the run is legitimate short-form abbreviations.
  let shortRun: string[] = [];
  for (const t of [...tokens, '']) {
    const isShort = /^[A-Za-z]{1,2}$/.test(t);
    if (isShort) {
      shortRun.push(t);
    } else {
      const nonAllowed = shortRun.filter((s) => !SHORT_TOKEN_ALLOWLIST.has(s.toUpperCase()));
      if (nonAllowed.length >= SHRAPNEL_RUN_THRESHOLD) return true;
      shortRun = [];
    }
  }

  // A lone "0" or "1" standing between two word tokens is a misread "O"/"I"
  // ("CTI 0 N" for "CONVICTION", "AS 0 KA" for "ASOKA") — real names never
  // isolate a single digit between two letter-only tokens.
  for (let i = 1; i < tokens.length - 1; i++) {
    if (
      (tokens[i] === '0' || tokens[i] === '1') &&
      /^[A-Za-z]+$/.test(tokens[i - 1]) &&
      /^[A-Za-z]+$/.test(tokens[i + 1])
    ) {
      return true;
    }
  }

  // Fewer than 2 real (3+ letter) words means the string is a fragment, not
  // an entity name ("SERIES 1", "ACCOU NT" — a word split by OCR into two
  // pieces, one too short to count).
  const realWords = tokens.filter((t) => /^[A-Za-z]{3,}$/.test(t.replace(/[^A-Za-z]/g, ''))).length;
  if (realWords < 2) return true;

  // A name that trails off in a bare "SERIES" with no identifier after it is
  // an incomplete read of a series-linked investor.
  if (/\bSERIES\s*$/i.test(n)) return true;

  const letters = n.replace(/[^A-Za-z]/g, '').length;
  return letters / n.length < 0.6;
}

/**
 * The share of investor rows whose name may be unreadable before the whole
 * anchor write is refused (W-81). Above this the name column itself failed to
 * read; below it, a stray row is tolerated and only reported.
 */
export const NAME_QUALITY_FLOOR = 0.3;

/**
 * A gate's verdict. `not_checkable` is a THIRD state, distinct from passed and
 * failed: the letter's own printed figure was unreadable, so there is nothing to
 * reconcile against. It is not a pass.
 */
export interface AnchorCheck {
  name: string;
  passed: boolean;
  notCheckable?: boolean;
  detail: string;
}

type AnchorRow = NonNullable<AnchorInvestorData['investorList']>[number];

/** A name that visibly starts or stops part-way, or was not read at all. */
export function isCutName(name: string): boolean {
  const n = (name || '').trim();
  // A name that starts with a bracket has lost the words before it.
  if (!/^[\p{L}\p{N}"']/u.test(n)) return true;
  if (/(?:[-–&/,({[]|\bA\/C|\bAND|\bOF|\bTHE)$/i.test(n)) return true;
  const unopened = n.split(')').length - n.split('(').length;
  // Letters print the offshore-derivative suffix with a bracket nothing opens ("… (SINGAPORE) PTE-ODI )"),
  // after the name's own brackets; with no bracket before it, the start of the name may be missing.
  if (unopened === 1 && n.includes('(') && /-\s?ODI\s?\)$/i.test(n)) return false;
  return unopened !== 0;
}

/** Text that belongs to the page around a table (registration number, address, web or phone line), never to a name. */
const PAGE_FURNITURE_RE = /\bCIN\b|\b[UL]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}\b|@|\bwww\.|https?:|\bregistered (office|address)\b|\bcorporate office\b|\bcontact no\b|\be-?mail\b|\btel(ephone)?\s*[.:]|\d+(\.\d+)?\s*%/i;
const LONG_NAME_MIN = 150;
const LONG_NAME_TIMES_MEDIAN = 3;

const flat = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

/**
 * Whether a name holds something no investor's name holds: the row's own figures, the issuer's own name, page
 * address or footer text, or far more text than the names around it. It guards the save against a reader fault
 * on a letter layout not seen yet.
 */
export function foreignTextTest(rows: AnchorRow[], companyName: string): (name: string, row: AnchorRow) => boolean {
  const lengths = rows.map((r) => (r.name || '').trim().length).filter((n) => n > 0).sort((a, b) => a - b);
  const median = lengths[Math.floor(lengths.length / 2)] ?? 0;
  const longest = Math.max(LONG_NAME_MIN, median * LONG_NAME_TIMES_MEDIAN);
  const core = flat(companyName).replace(/ (LIMITED|LTD)$/, '');
  return (name, row) => {
    const n = (name || '').trim();
    if (!n) return false;
    if (n.length > longest || PAGE_FURNITURE_RE.test(n)) return true;
    if (core && new RegExp(`\\b${core} (LIMITED|LTD)\\b`).test(flat(n))) return true;
    const digits: string[] = n.replace(/(\d),(?=\d)/g, '$1').match(/\d+/g) ?? [];
    const figures = [row.shares, Math.round((Number(row.amount) || 0) * 1e7)];
    return figures.some((f) => f >= 1000 && digits.includes(String(f)));
  };
}

/**
 * Rows of a share count are matched in order, and only when the stored and read rows hold that count the same
 * number of times; otherwise the order cannot say which name belongs to which row.
 * A name read whole from its cell is never overwritten, and a cut stored name gives way to one that is not.
 */
function keepStoredNames(read: AnchorRow[], stored: AnchorRow[], unusable: (name: string, row: AnchorRow) => boolean): AnchorRow[] {
  const byShares = (list: AnchorRow[], shares: number) => list.filter((r) => r.shares === shares);
  const taken = new Map<number, number>();
  return read.map((row) => {
    const held = byShares(stored, row.shares);
    const n = taken.get(row.shares) ?? 0;
    taken.set(row.shares, n + 1);
    if (row.nameWhole || row.nameUnproven || (row.nameFromGrid && row.name.trim()) || held.length !== byShares(read, row.shares).length || !held[n].name?.trim()) return row;
    const bad = (name: string) => isCutName(name) || unusable(name, row);
    if (bad(held[n].name) && !bad(row.name)) return row;
    return { ...row, name: held[n].name, type: held[n].type };
  });
}

/**
 * Reconcile the SUMMED investor rows against the letter's OWN PRINTED totals.
 *
 * Round 3 compared `data.totalSharesOffered` with the sum of the rows — but the
 * parser derives that total BY summing the rows, so the gate was `x === x` and
 * could never fail. The printed figures now travel separately
 * (`printedTotalShares` / `printedTotalAmountRaised` / `printedCount`), read off
 * the letter's Total row and prose, so the comparison is real.
 *
 * WHEN A PRINTED FIGURE IS NULL the scan could not read it. The gate reports
 * `not_checkable` and the run is REFUSED — unless BOTH of the parser's own
 * independent cross-checks passed:
 *   - percentageCheckPassed: every row's printed percentage matched its share of
 *     the summed total, and those percentages summed to 100. The percentages are
 *     an independent statement of the same allocation, so a mis-read share count
 *     would not land on them.
 *   - sharesTimesPriceCheckPassed: the summed amounts matched summed shares x
 *     the bid price derived from the rows.
 * Together those two are an independent corroboration of the row set, which is
 * what the printed total would otherwise have provided. Neither alone suffices,
 * which is why the rule requires both.
 */
export function runAnchorChecks(data: AnchorInvestorData): AnchorCheck[] {
  const rows = data.investorList || [];
  const sumShares = rows.reduce((t, r) => t + (Number(r.shares) || 0), 0);
  const sumAmount = rows.reduce((t, r) => t + (Number(r.amount) || 0), 0);

  const d = data as AnchorInvestorData & {
    printedTotalShares?: number | null;
    printedTotalAmountRaised?: number | null;
    printedCount?: number | null;
    percentageCheckPassed?: boolean;
    sharesTimesPriceCheckPassed?: boolean;
    rowErrors?: number;
  };
  const rowErrors = d.rowErrors ?? 0;
  // Round 2 (Hole 1): a partially-read letter (rowErrors > 0) has UNDERSTATED
  // `investorList`/summed totals by construction - the row-arithmetic
  // cross-checks can both pass against that understated sum with no
  // relationship to whether the FULL letter's totals are what got persisted.
  // `corroborated` therefore requires rowErrors === 0: it is only ever asked
  // to stand in for a printed total the scan could not read, never for rows
  // the scan could not read.
  const corroborated =
    rowErrors === 0 && d.percentageCheckPassed === true && d.sharesTimesPriceCheckPassed === true;

  const reconcile = (
    name: string,
    printed: number | null | undefined,
    summed: number,
    agrees: (p: number) => boolean,
    unit: string
  ): AnchorCheck => {
    if (printed === null || printed === undefined) {
      return {
        name,
        // Not checkable is only survivable when the parser's two independent
        // cross-checks both corroborated the rows.
        passed: corroborated,
        notCheckable: true,
        detail:
          `the letter's printed ${unit} could not be read; ` +
          (corroborated
            ? 'accepted because the percentage and shares-x-price cross-checks both passed'
            : 'REFUSED because the parser cross-checks did not both pass'),
      };
    }
    return {
      name,
      passed: agrees(printed),
      detail: `rows sum to ${summed} ${unit} vs the letter's printed ${printed} ${unit}`,
    };
  };

  return [
    {
      name: 'investor_rows_present',
      passed: rows.length > 0,
      detail: `${rows.length} investor rows parsed`,
    },
    // Round 2 (Hole 1): unconditional - independent of whether any printed
    // total happens to be readable. A printed total that numerically agrees
    // with `sumShares`/`sumAmount` when rowErrors > 0 is NOT real
    // corroboration: those sums are understated by construction (rows the
    // scan could not reconcile are missing from them), so agreement with an
    // understated figure proves nothing and must not let the letter through.
    {
      name: 'no_row_errors',
      passed: rowErrors === 0,
      detail:
        rowErrors === 0
          ? 'every investor row reconciled cleanly'
          : `${rowErrors} rows unreadable, totals not corroborated`,
    },
    reconcile(
      'count_matches_printed',
      d.printedCount,
      rows.length,
      (p) => p === rows.length,
      'investor count'
    ),
    reconcile(
      'shares_sum_to_printed_total',
      d.printedTotalShares,
      sumShares,
      (p) => p === sumShares,
      'shares'
    ),
    reconcile(
      'amounts_sum_to_printed_total',
      d.printedTotalAmountRaised,
      Number(sumAmount.toFixed(4)),
      (p) => Math.abs(sumAmount - p) <= AMOUNT_TOLERANCE_CRORE,
      'Cr'
    ),
    {
      // The parser derives these two from the rows, so this is a shape check
      // (the carried totals are the ones actually written), never a
      // reconciliation — the reconciliations above are the real gates.
      name: 'carried_totals_match_rows',
      passed:
        sumShares === data.totalSharesOffered &&
        Math.abs(sumAmount - data.totalAmountRaised) <= AMOUNT_TOLERANCE_CRORE &&
        data.anchorInvestorsCount === rows.length,
      detail:
        `carried ${data.totalSharesOffered} shares / ${data.totalAmountRaised} Cr / ` +
        `${data.anchorInvestorsCount} investors vs rows ${sumShares} / ${sumAmount.toFixed(4)} / ${rows.length}`,
    },
    {
      name: 'totals_positive',
      passed: data.totalSharesOffered > 0 && data.totalAmountRaised > 0,
      detail: `shares ${data.totalSharesOffered}, amount ${data.totalAmountRaised} Cr`,
    },
    {
      // bid_date is NOT NULL on anchor_investors, so a missing date cannot be written at all.
      name: 'required_dates_present',
      passed: data.bidDate instanceof Date,
      detail: `bid=${String(data.bidDate)}`,
    },
  ];
}


export async function persistAnchorReport(
  ipoId: string,
  options: AnchorPersistOptions,
  deps: AnchorPersisterDeps
): Promise<AnchorPersistSummary> {
  const apply = options.apply === true;
  const empty: AnchorPersistSummary = {
    written: 0,
    investorsWritten: 0,
    totals: null,
    checks: [],
    notCheckable: [],
    refusedReason: null,
    refusedKind: null,
    lowConfidenceNames: [],
    skippedBlankNames: 0,
    applied: apply,
  };

  // `ipos.scraper_locked` — the admin "hands off this row" flag. persistFilingExtraction
  // refuses a locked IPO before its first write; this door did not check it at all, so
  // `--doc-type ANCHOR_ALLOCATION_REPORT` wrote through the lock. Checked HERE, in the
  // door, rather than in the CLI, so every caller of the persister is covered.
  const existing = await deps.ipoRepository.findById(ipoId);
  if (!existing) {
    return {
      ...empty,
      refusedReason: `persistAnchorReport: no IPO row for id ${ipoId}`,
      refusedKind: 'ipo_missing',
    };
  }
  if (scraperWriteBlocked(existing)) {
    const reason =
      `IPO ${ipoId} (${existing.companyName ?? 'unknown'}) is scraper-write-blocked (locked or hidden) — ` +
      'refusing the entire anchor write. Clear the lock / unhide in admin to allow it.';
    logger.warn({ ipoId }, '[AnchorPersister] IPO is scraper-write-blocked — writing NOTHING');
    return { ...empty, refusedReason: reason, refusedKind: 'scraper_write_blocked' };
  }

  const data = await deps.scrapeAnchorReport(ipoId, options.companyName);
  if (!data) {
    return {
      ...empty,
      refusedReason: 'no anchor allocation report parsed for this IPO',
      refusedKind: 'no_report',
    };
  }

  const checks = runAnchorChecks(data);
  const failed = checks.filter((c) => !c.passed);
  const notCheckable = checks.filter((c) => c.notCheckable).map((c) => c.name);
  if (failed.length > 0) {
    const reason = failed.map((c) => `${c.name}: ${c.detail}`).join('; ');
    const lowConfidenceNames = (data.investorList || [])
      .map((r) => r.name)
      .filter((n) => isLowConfidenceName(n));
    logger.warn(
      { ipoId, companyName: options.companyName, failed: failed.map((c) => c.name) },
      '[AnchorPersister] arithmetic gate failed — writing NOTHING'
    );
    return { ...empty, checks, notCheckable, lowConfidenceNames, refusedReason: reason, refusedKind: 'arithmetic' };
  }

  // Names are not an arithmetic gate by design (WHY GATES, top of file) — a
  // name not read is a failure on that ONE row, not a reason to refuse the
  // whole filing. The row is written with a blank name; a garbled-but-present
  // name is written as-is, only flagged in `lowConfidenceNames`.
  // A report is read again for its figures. The same scan reads names differently from run to run, sometimes
  // cut short or blank, so unless the name was read whole from its cell, a stored name stays on the row that still holds the same shares. Decided from the
  // stored row, not the document status: a retried or interrupted re-read must keep them too.
  const stored = await (deps.anchorInvestorRepository as {
    findByIPOId?(id: string): Promise<{
      bidDate?: string | Date | null;
      investorList?: AnchorInvestorData['investorList'] | null;
    } | null>;
  }).findByIPOId?.(ipoId);
  const storedRows = stored?.investorList ?? [];
  const readRows = data.investorList || [];
  const unusable = foreignTextTest(readRows, options.companyName);
  // A name holding other text is dropped before the stored names are matched, so the stored one stays.
  // A name that cannot be proven whole (loose OCR, a text page with no ruled cell) is never shown, and no stored
  // name stands in for it: the stored one may be the same cut read. The row keeps its figures.
  // A grid row whose name read blank is unproven too: a stored name there may be two rows joined.
  // A leading bracket means the words before it are missing, however the name was read.
  const notProven = (r: AnchorRow) =>
    Boolean(r.nameUnproven || (r.nameFromGrid && !r.name.trim()) || /^\s*[([{)\]}]/.test(r.name || ''));
  const usable = readRows.map((r) => {
    if (notProven(r)) return { ...r, name: '', nameWhole: false, nameFromGrid: false, nameUnproven: true };
    return unusable(r.name, r) ? { ...r, name: '', nameWhole: false, nameFromGrid: false } : r;
  });
  const unproven = readRows.filter(notProven).length;
  const chosen = keepStoredNames(usable, storedRows, unusable);
  const rows = chosen.map(({ nameWhole, nameFromGrid: _grid, nameUnproven: _unproven, ...row }) =>
    unusable(row.name, row) || (!nameWhole && isCutName(row.name)) ? { ...row, name: '' } : row
  );
  const namedRows = rows.filter((r) => r.name.trim().length > 0);
  const skippedBlankNames = rows.length - namedRows.length;
  const storedNamed = storedRows.filter((r) => !isCutName(r.name) && !unusable(r.name, r)).length;

  // Unproven rows are blank on purpose, so they are left out; the rest of the letter is still compared.
  if (skippedBlankNames > unproven && namedRows.length + unproven < storedNamed) {
    const reason =
      `anchor write refused: ${skippedBlankNames} investor name(s) read blank and the write would hold ` +
      `${namedRows.length} named investors where ${storedNamed} are stored`;
    logger.warn({ ipoId, skippedBlankNames }, '[AnchorPersister] blank names would delete stored investors');
    return { ...empty, checks, notCheckable, skippedBlankNames, refusedReason: reason, refusedKind: 'blank_names' };
  }

  if (rows.length > unproven && namedRows.length === 0) {
    const reason =
      `anchor write refused: all ${rows.length} investor rows have a blank name — ` +
      'nothing to publish';
    logger.warn(
      { ipoId, rows: rows.length },
      '[AnchorPersister] every investor row has a blank name — writing NOTHING'
    );
    return {
      ...empty,
      checks,
      notCheckable,
      skippedBlankNames,
      refusedReason: reason,
      refusedKind: 'blank_names',
    };
  }

  // A name read whole from its cell is what the letter prints ("ULGF00117/04/06GRATGROWTH104"), never a misread.
  const lowConfidenceNames = chosen
    .filter((r) => !r.nameWhole && !isCutName(r.name))
    .map((r) => r.name)
    .filter((n) => isLowConfidenceName(n));

  // An undated letter reads an earlier printed date (advert, RHP) as its own, so a later stored date stays.
  const storedDate = stored?.bidDate ? new Date(stored.bidDate) : null;
  const bidDate = storedDate && data.bidDate && storedDate > data.bidDate ? storedDate : data.bidDate;

  // W-81 name-quality gate. A blank name counts as a failed name, not as a free
  // pass: both come from the same broken read of the scan.
  // Names blanked as unproven are already off the page; they do not count against what is published.
  const unreadableNames = lowConfidenceNames.length + Math.max(0, skippedBlankNames - unproven);
  if (rows.length > 0 && unreadableNames / rows.length > NAME_QUALITY_FLOOR) {
    const reason =
      `anchor write refused: ${unreadableNames} of ${rows.length} investor names are ` +
      `unreadable (> ${Math.round(NAME_QUALITY_FLOOR * 100)}% floor) - the name column ` +
      'was not read, publishing it would show garbled investors';
    logger.warn(
      { ipoId, rows: rows.length, unreadableNames, lowConfidenceNames },
      '[AnchorPersister] name-quality gate failed - writing NOTHING'
    );
    return {
      ...empty,
      checks,
      notCheckable,
      lowConfidenceNames,
      skippedBlankNames,
      refusedReason: reason,
      refusedKind: 'name_quality',
    };
  }

  const totals = {
    shares: data.totalSharesOffered,
    amountCrore: data.totalAmountRaised,
    count: data.anchorInvestorsCount,
  };

  // D56: the investor list passes the anchor check (row shape, percentages within 100).
  const newFieldGate = gateNewFieldWrite({ door: 'anchor-persister', source: 'ANCHOR_ALLOCATION_REPORT', ipoId, values: { anchorInvestors: namedRows } });
  if (newFieldGate.refused.length > 0) {
    const reason = `anchor write refused: ${newFieldGate.findings.map((f) => f.message).join('; ')}`;
    return { ...empty, checks, notCheckable, lowConfidenceNames, skippedBlankNames, refusedReason: reason, refusedKind: 'field_check' };
  }

  // Admin field protection. Whole-row semantics: createAnchorInvestors rewrites
  // every column of the single anchor row, so a protected field cannot survive a
  // partial write — if any is protected, nothing is written.
  /**
   * Every column this persister writes, in one object. Built once and used by
   * BOTH gates that reason about the whole row: admin field protection (which
   * refuses the write if any column is protected, because the row is rewritten
   * whole) and the s7c consolidation call (which files provenance per column).
   */
  const anchorRowPayload: Record<string, unknown> = {
    bidDate,
    totalSharesOffered: data.totalSharesOffered,
    totalAmountRaised: data.totalAmountRaised,
    anchorInvestorsCount: data.anchorInvestorsCount,
    lockIn50PercentDate: data.lockIn50PercentDate,
    lockInRemainingDate: data.lockInRemainingDate,
    investorList: rows,
  };

  if (deps.protectionFilter) {
    const payload = anchorRowPayload;
    const result = await deps.protectionFilter(ipoId, 'anchor_investors', payload, 'DRHP');
    const kept = result.filtered as Record<string, unknown>;
    const blocked = Object.keys(payload).filter((c) => !(c in kept));
    if (blocked.length > 0) {
      const reason =
        `anchor_investors write refused: ${blocked.join(', ')} ` +
        'protected by an admin edit, and this row is rewritten whole';
      logger.warn({ ipoId, blocked }, '[AnchorPersister] protected field — writing NOTHING');
      return {
        ...empty,
        checks,
        notCheckable,
        lowConfidenceNames,
        skippedBlankNames,
        refusedReason: reason,
        refusedKind: 'protected_field',
      };
    }
  }

  // ---- Item 1 slice s7c: the eighth child table's provenance --------------
  //
  // Flag OFF: nothing below runs and the write is byte-identical to the
  // pre-s7c one. Flag ON: every column of the anchor row is sent to the
  // consolidator so `field_sources` carries a row per (ipo, anchor_investors,
  // '', column) — the provenance the other seven tables already file.
  //
  // NO VALUE IS MERGED BACK, and that is a decision, not an omission. This
  // row's seven columns are ONE arithmetic unit: `runAnchorChecks` passes only
  // because the investor rows sum to the printed totals. Taking one column's value from a different source
  // while the rest come from this read would publish a row whose own gates no
  // longer close — an anchor book whose investors do not add up. The day a
  // second source writes this table, the merge-back has to be decided for the
  // row AS A SET (re-run `runAnchorChecks` over the merged row), never field by
  // field. Until then the resolved values are expected to equal this run's,
  // since this persister is the table's only writer.
  const unresolvedChildRows: string[] = [];
  let markerWriteFailed = 0;
  if (apply && FEATURE_FLAGS.ENABLE_CHILD_TABLE_CONSOLIDATION) {
    const noter = createChildRowNoter({
      apply,
      ipoId,
      source: ANCHOR_SOURCE,
      lineage: () => ({ method: 'ANCHOR_ALLOCATION_REPORT', docType: ANCHOR_DOC_TYPE }),
      fieldSources: deps.fieldSources,
      updatedBy: 'ANCHOR_PERSISTER',
      logPrefix: '[AnchorPersister]',
    });
    const rowKey = anchorInvestorsRowKey();
    if (!deps.childRowConsolidator) {
      logger.error(
        { ipoId, table: 'anchor_investors' },
        '[AnchorPersister] ENABLE_CHILD_TABLE_CONSOLIDATION is on but no childRowConsolidator was injected — falling back to the unresolved write'
      );
      unresolvedChildRows.push(`anchor_investors ${rowKey} (no childRowConsolidator injected)`);
      await noter.markChildRowsUnresolved('anchor_investors', 'no-consolidator-injected');
    } else {
      let resolved: ConsolidatedChildRowsResult | undefined;
      try {
        resolved = await deps.childRowConsolidator.consolidatedUpsertChildRows(
          ipoId,
          'anchor_investors',
          [{ rowKey, data: anchorRowPayload }],
          ANCHOR_SOURCE,
          ANCHOR_DOC_TYPE
        );
      } catch (error) {
        // The row is still written below, unchanged — losing provenance is the
        // cheap loss, losing the anchor table off the live page is not.
        const why = await noter.noteConsolidationThrew('anchor_investors', error, { rowKey });
        unresolvedChildRows.push(`anchor_investors ${rowKey} (${why})`);
      }
      const decided = resolved?.rows[0];
      if (resolved !== undefined && (!decided || decided.skipped)) {
        const reason = decided?.skipReason ?? 'NO_RESULT';
        unresolvedChildRows.push(`anchor_investors ${rowKey} (consolidation skipped: ${reason})`);
        await noter.markChildRowsUnresolved('anchor_investors', `consolidation-skipped: ${reason}`);
      }
    }
    markerWriteFailed = noter.getMarkerWriteFailures();
  }

  if (apply) {
    const write = deps.persist ?? createAnchorInvestors;
    await write(deps.anchorInvestorRepository, ipoId, {
      bidDate,
      totalSharesOffered: data.totalSharesOffered,
      totalAmountRaised: data.totalAmountRaised,
      anchorInvestorsCount: data.anchorInvestorsCount,
      lockIn50PercentDate: data.lockIn50PercentDate,
      lockInRemainingDate: data.lockInRemainingDate,
      // Names are stored exactly as read — never "cleaned up" into a
      // plausible-looking name the document does not contain.
      investorList: rows,
    });
  }

  logger.info(
    { ipoId, apply, ...totals, lowConfidenceNames: lowConfidenceNames.length, skippedBlankNames },
    '[AnchorPersister] anchor report persisted'
  );

  // S-02 hook — H3. Recorded only on the applied path: a dry run computed a plan
  // and wrote nothing, so claiming the step DONE would be a lie. Every refusal
  // above returns before this point, and each of those refusals is already
  // reported to the caller in `refusedReason`.
  if (apply) {
    await recordLiveStep(ipoId, 'H3', {
      source: 'ANCHOR_ALLOCATION_REPORT',
      evidence: {
        investorsWritten: rows.length,
        totals,
        lowConfidenceNames: lowConfidenceNames.length,
        skippedBlankNames,
      },
    });
  }

  return {
    // Only when consolidation ran and something went wrong. Absent otherwise,
    // so the flag-OFF summary is byte-identical to the pre-s7c one.
    ...(unresolvedChildRows.length > 0 ? { unresolvedChildRows } : {}),
    ...(markerWriteFailed > 0 ? { markerWriteFailed } : {}),
    written: 1,
    investorsWritten: rows.length,
    totals,
    checks,
    notCheckable,
    refusedReason: null,
    refusedKind: null,
    lowConfidenceNames,
    skippedBlankNames,
    applied: apply,
  };
}
