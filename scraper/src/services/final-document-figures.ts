/**
 * The financial figures of an IPO with a final offer document (RHP, prospectus).
 *
 * A figure only the draft printed is not shown as final, and a final figure about 10x or 100x from the
 * draft's is a unit or digit misread: both are blank, never a guess (spec §1 document type order, OD-30).
 */
import type { TableReceipt } from './financial-document-rank.js';

export const STATEMENT_COLUMNS = [
  'revenue', 'totalIncome', 'ebitda', 'pat', 'netWorth',
  'epsBasic', 'epsDiluted', 'opCashFlow', 'dscr', 'rentExpense',
] as const;
export type StatementColumn = (typeof STATEMENT_COLUMNS)[number];

/** The extractor series behind each statement column. */
export const STATEMENT_SERIES: Readonly<Record<StatementColumn, string>> = {
  revenue: 'revenue_by_fy', totalIncome: 'total_income_by_fy', ebitda: 'ebitda_by_fy', pat: 'pat_by_fy',
  netWorth: 'net_worth_by_fy', epsBasic: 'eps_basic_by_fy', epsDiluted: 'eps_diluted_by_fy',
  opCashFlow: 'op_cash_flow_by_fy', dscr: 'dscr_by_fy', rentExpense: 'rent_by_fy',
};

/** Balance sheet totals and ratios the same year rows carry (`period_figures`). */
export const BALANCE_COLUMNS = [
  'totalAssets', 'totalLiabilities', 'totalBorrowing', 'reserves', 'nav', 'roe', 'ronw', 'roce', 'debtToEquity',
] as const;
export type BalanceColumn = (typeof BALANCE_COLUMNS)[number];

/** Per share or a ratio: never unit-converted, and one misread does not condemn the table's unit. */
const SHARE_OR_RATIO: ReadonlySet<string> = new Set(['epsBasic', 'epsDiluted', 'dscr', 'nav', 'roe', 'ronw', 'roce', 'debtToEquity']);
/** A split or bonus restates these tenfold, so their size says nothing about a misread. */
const PER_SHARE_RESTATED: ReadonlySet<string> = new Set(['epsBasic', 'nav']);

const FY_SLOTS = [2022, 2023, 2024] as const;
const FD_FY_PREFIX = { revenueFy: 'revenue', profitFy: 'pat', ebitdaFy: 'ebitda', totalIncomeFy: 'totalIncome' } as const;
/** `financial_data` columns read off the statements; offer terms (market cap, holdings) are not. */
export const FINANCIAL_DATA_STATEMENT_COLUMNS: readonly string[] = [
  ...Object.keys(FD_FY_PREFIX).flatMap((p) => FY_SLOTS.map((y) => `${p}${y}`)),
  'netWorth', 'eps', 'ronw', 'currentRatio', 'quickRatio', 'inventoryTurnover',
];

/** A restated figure moves by per cent; a lakh, million or crore slip moves it tenfold or more. */
const GROSS_RATIO = 8;

export function isGrossDifference(reference: number, incoming: number): boolean {
  const a = Math.abs(reference);
  const b = Math.abs(incoming);
  return a > 0 && b > 0 && Math.max(a / b, b / a) >= GROSS_RATIO;
}

/** Percentage points by which a printed return may differ from the one worked out (OD-357). */
const RETURN_TOLERANCE = 0.1;
/** A draft figure within this share of the final one is the same figure, rounded. */
const DRAFT_MATCH = 0.005;
/** Beside a printed return smaller than this (percent), the tolerance is too wide to prove anything. */
const RETURN_PROOF_FLOOR = 1;

export const statementCell = (rowKey: string, column: string): string => `${rowKey}|${column}`;

/** Every document on record as printing this cell is a draft; no record at all says nothing. */
export function printedOnlyByDraftCell(receipts: readonly TableReceipt[], rowKey: string, column: string): boolean {
  const printed = receipts.filter((r) => r.rowKey === rowKey && r.fieldName === column);
  return printed.length > 0 && printed.every((r) => r.document.docType === 'DRHP');
}

export interface FinalFigure {
  rowKey: string;
  column: StatementColumn | BalanceColumn;
  /** As this document printed it, in the row's unit. */
  incoming: number;
  /** The draft's figure in the same unit, or null when the draft printed none. */
  draft: number | null;
  /** The draft's figure came off a scanned or mixed page (OD-376). */
  draftScanned?: boolean;
  /** Crore per one of the row's unit, where rows of one IPO are stored in different units. */
  scale?: number;
}

/**
 * OD-357: does profit over the net worth this document divides by give the return it prints? The printed
 * average net worth is the only denominator where there is one; otherwise closing, or opening and closing.
 */
function returnTies(pat: number, ronw: number, netWorth: number, opening: number | undefined, average: number | undefined): boolean {
  const denominators = average !== undefined ? [average] : [netWorth, ...(opening !== undefined ? [(opening + netWorth) / 2] : [])];
  return netWorth > 0 && denominators.some((d) => d > 0 && Math.abs((pat / d) * 100 - ronw) <= RETURN_TOLERANCE + 1e-9);
}

const matchesDraft = (f: FinalFigure): boolean =>
  f.draft !== null && f.draft !== 0 && Math.abs(f.incoming - f.draft) <= Math.abs(f.draft) * DRAFT_MATCH;

/** `tied`: profit and net worth whose own return ties. `proven`: tied, and the draft cannot be the judge. */
function provenByOwnReturn(
  figures: readonly FinalFigure[],
  averages: ReadonlyMap<string, number>
): { tied: Set<string>; proven: Set<string> } {
  const byCell = new Map(figures.map((f) => [statementCell(f.rowKey, f.column), f]));
  const openingKey = (rowKey: string) => rowKey.replace(/^\d+/, (y) => String(Number(y) - 1));
  const tied = new Set<string>();
  const proven = new Set<string>();
  /** Rows the draft printed no return for: the proof there also needs a second tied year of the column. */
  const needSecondYear: string[][] = [];
  for (const rowKey of new Set(figures.map((f) => f.rowKey))) {
    const [pat, netWorth, ronw] = (['pat', 'netWorth', 'ronw'] as const).map((c) => byCell.get(statementCell(rowKey, c)));
    if (!pat || !netWorth || !ronw || Math.abs(ronw.incoming) < RETURN_PROOF_FLOOR) continue;
    const prior = byCell.get(statementCell(openingKey(rowKey), 'netWorth'));
    const inThisRowsUnit = (v: number | null | undefined) =>
      v === null || v === undefined ? undefined : (v * (prior?.scale ?? 1)) / (netWorth.scale ?? 1);
    const average = averages.get(rowKey);
    if (!returnTies(pat.incoming, ronw.incoming, netWorth.incoming, inThisRowsUnit(prior?.incoming), average)) continue;
    // With no draft return to catch a profit and a return both misread, a return of 100% or more proves nothing.
    if (ronw.draft === null && Math.abs(ronw.incoming) >= 100) continue;
    const cells = [statementCell(rowKey, 'pat'), statementCell(rowKey, 'netWorth')];
    for (const cell of cells) tied.add(cell);
    // A return far from the draft's leaves the draft as judge. So does a draft with no return, unless the
    // draft's own profit or this document's printed average vouches as well.
    if (ronw.draft !== null && isGrossDifference(ronw.draft, ronw.incoming)) continue;
    if (ronw.draft === null && !matchesDraft(pat) && average === undefined) continue;
    let draftCannotJudge = matchesDraft(pat) || matchesDraft(netWorth);
    if (!draftCannotJudge && pat.draft !== null && netWorth.draft !== null && ronw.draft !== null) {
      // Both off by one factor is the final table's unit, not a misread draft.
      const oneUnit =
        isGrossDifference(pat.draft, pat.incoming) &&
        isGrossDifference(netWorth.draft, netWorth.incoming) &&
        !isGrossDifference(pat.incoming / pat.draft, netWorth.incoming / netWorth.draft);
      const draftOpening = inThisRowsUnit(prior?.draft);
      draftCannotJudge =
        !oneUnit &&
        !returnTies(pat.draft, ronw.draft, netWorth.draft, draftOpening, undefined) &&
        !(average !== undefined && returnTies(pat.draft, ronw.draft, netWorth.draft, undefined, average));
    }
    if (!draftCannotJudge) continue;
    if (ronw.draft === null) needSecondYear.push(cells);
    else for (const cell of cells) proven.add(cell);
  }
  const tiedYears = (cell: string) => {
    const basisAndColumn = cell.slice(cell.indexOf(':'));
    return [...tied].filter((c) => c.endsWith(basisAndColumn)).length;
  };
  for (const cells of needSecondYear) for (const cell of cells) if (tiedYears(cell) >= 2) proven.add(cell);
  return { tied, proven };
}

/**
 * Cells of this final document that are misread by a unit or a digit. A figure the document proves by its
 * own printed return is not one, whatever the draft holds. A column that is misread once is not trusted for a
 * year the draft cannot vouch for (nor, where the proof overrode the draft, for a year that does not tie by
 * itself), and two misread amount columns condemn every such amount: the table's unit was wrong. Basic EPS is not judged: a share split or bonus restates it
 * tenfold, and the RHP reader emits it only when a second place in the document agrees (prove_eps).
 */
export function grosslyMisreadCells(
  figures: readonly FinalFigure[],
  averageNetWorth: ReadonlyMap<string, number> = new Map()
): Set<string> {
  const { tied, proven } = provenByOwnReturn(figures, averageNetWorth);
  const misread = figures.filter((f) => !PER_SHARE_RESTATED.has(f.column) && f.draft !== null && isGrossDifference(f.draft, f.incoming));
  const gross = misread.filter((f) => !proven.has(statementCell(f.rowKey, f.column)));
  const columns = new Set<string>(gross.map((f) => f.column));
  const wholeTable = [...columns].filter((c) => !SHARE_OR_RATIO.has(c)).length >= 2;
  // A column where the proof overrode the draft: one proven year does not vouch for the others.
  const overridden = new Set<string>(misread.filter((f) => proven.has(statementCell(f.rowKey, f.column))).map((f) => f.column));
  const held = new Set(gross.map((f) => statementCell(f.rowKey, f.column)));
  for (const f of figures) {
    const cell = statementCell(f.rowKey, f.column);
    if (overridden.has(f.column)) {
      // Each other year of a column the proof took over stands only on its own return.
      if (!tied.has(cell) || (f.draft === null && wholeTable)) held.add(cell);
    } else if (f.draft === null && (columns.has(f.column) || (wholeTable && !SHARE_OR_RATIO.has(f.column)))) {
      held.add(cell);
    }
  }
  return held;
}

const isScannedDraft = (r: TableReceipt): boolean =>
  r.document.docType === 'DRHP' && (r.sourceText === 'OCR' || r.sourceText === 'MIXED');

export const hasScannedDraft = (receipts: readonly TableReceipt[]): boolean => receipts.some(isScannedDraft);

/** The draft's record of this cell is not from a text layer: one misread digit there is a tenfold figure. */
export function scannedDraft(receipts: readonly TableReceipt[], rowKey: string, column: string): boolean {
  return receipts.some((r) => r.rowKey === rowKey && r.fieldName === column && isScannedDraft(r));
}

/**
 * The other final document type (the prospectus for an RHP read, the RHP for a prospectus read) printed this cell
 * as the same figure, from its text. A second copy of the same type is the same page read twice, not a second sign.
 */
export function printedAlikeByOtherFinal(
  receipts: readonly TableReceipt[],
  readDocType: string,
  figure: FinalFigure,
  toRowUnit: (value: number, unit: string) => number
): boolean {
  const otherType = readDocType === 'RHP' ? 'PROSPECTUS' : readDocType === 'PROSPECTUS' ? 'RHP' : null;
  return receipts.some((r) => {
    const { documentId, docType } = r.document;
    if (r.rowKey !== figure.rowKey || r.fieldName !== figure.column || docType !== otherType) return false;
    if (r.sourceText === 'OCR' || r.sourceText === 'MIXED') return false;
    const printed = Number(r.value);
    if (r.value === null || r.value === undefined || !Number.isFinite(printed)) return false;
    if (SHARE_OR_RATIO.has(figure.column)) return Math.abs(figure.incoming - printed) <= Math.abs(printed) * DRAFT_MATCH;
    // An amount with no unit on record confirms nothing: the unit is what is in question.
    const unit = receipts.find((u) => u.rowKey === r.rowKey && u.fieldName === 'unit' && u.document.documentId === documentId)?.value;
    if (!unit) return false;
    const theirs = toRowUnit(printed, unit);
    return Math.abs(figure.incoming - theirs) <= Math.abs(theirs) * DRAFT_MATCH;
  });
}

/**
 * OD-376: a draft figure read off a scanned or mixed page condemns a final figure only until something
 * independent confirms that figure's unit. Text drafts judge as before (OD-281).
 */
export function misreadCellsBesideScannedDraft(
  figures: readonly FinalFigure[],
  averageNetWorth: ReadonlyMap<string, number>,
  confirmed: (figure: FinalFigure) => boolean,
  /** Cells held on an earlier read with no draft record left to judge them, and whether any draft record is scanned. */
  earlier: { cells: readonly string[]; besideScannedDraft: boolean } = { cells: [], besideScannedDraft: false }
): { held: Set<string>; unconfirmed: Set<string> } {
  const held = grosslyMisreadCells(figures, averageNetWorth);
  const unconfirmed = new Set<string>();
  // A carried hold stands, except beside a scanned draft, where an independent sign releases it and only that.
  const kept = new Set<string>();
  for (const cell of earlier.cells) {
    const figure = figures.find((f) => statementCell(f.rowKey, f.column) === cell);
    if (earlier.besideScannedDraft && figure && confirmed(figure)) continue;
    if (earlier.besideScannedDraft && !held.has(cell)) unconfirmed.add(cell);
    held.add(cell);
    kept.add(cell);
  }
  if (!figures.some((f) => f.draftScanned)) return { held, unconfirmed };
  const byTextDrafts = grosslyMisreadCells(
    figures.map((f) => (f.draftScanned ? { ...f, draft: null } : f)),
    averageNetWorth
  );
  for (const figure of figures) {
    const cell = statementCell(figure.rowKey, figure.column);
    if (!held.has(cell) || byTextDrafts.has(cell) || kept.has(cell)) continue;
    if (confirmed(figure)) held.delete(cell);
    else unconfirmed.add(cell);
  }
  return { held, unconfirmed };
}

/** The `financial_data` columns that carry the same figure as a held statement cell. */
export function heldFinancialDataColumns(held: ReadonlySet<string>, latestFy: number | undefined, basis: string): string[] {
  const has = (fy: number, column: string) => held.has(statementCell(`${fy}:${basis}`, column));
  const out: string[] = [];
  for (const fy of FY_SLOTS) {
    for (const [prefix, column] of Object.entries(FD_FY_PREFIX)) if (has(fy, column)) out.push(`${prefix}${fy}`);
  }
  if (latestFy !== undefined && has(latestFy, 'netWorth')) out.push('netWorth');
  if (latestFy !== undefined && has(latestFy, 'epsBasic')) out.push('eps');
  return out;
}

/** `financial_data` columns only a draft printed and this final document did not give. */
export function draftOnlyFinancialDataColumns(
  receipts: readonly TableReceipt[],
  givenByThisDocument: ReadonlySet<string>
): string[] {
  return FINANCIAL_DATA_STATEMENT_COLUMNS.filter(
    (c) => !givenByThisDocument.has(c) && printedOnlyByDraftCell(receipts, '', c)
  );
}

/** The draft's figure for one cell in the row's unit, from its record; null when it left none. */
export function draftFigure(
  receipts: readonly TableReceipt[],
  rowKey: string,
  column: string,
  toRowUnit: (value: number, draftUnit: string | null) => number
): number | null {
  const of = (name: string) =>
    receipts.find((r) => r.rowKey === rowKey && r.fieldName === name && r.document.docType === 'DRHP')?.value;
  const printed = of(column);
  if (printed === null || printed === undefined || printed === '' || !Number.isFinite(Number(printed))) return null;
  return SHARE_OR_RATIO.has(column) ? Number(printed) : toRowUnit(Number(printed), of('unit') ?? null);
}

/** This document printed the figure before and the cell was left blank: it was held then, and stays held. */
export function heldOnEarlierRead(
  receipts: readonly TableReceipt[],
  documentId: string | null | undefined,
  rowKey: string,
  column: string,
  incoming: number
): boolean {
  return receipts.some(
    (r) => r.rowKey === rowKey && r.fieldName === column && r.document.documentId === documentId && Number(r.value) === incoming
  );
}

/**
 * Blanks, in place, the cells of one statement row that must not be shown: a misread one, and, for a
 * final document, one only the draft printed, or one in a series this document was refused that no
 * other document printed. Admin-held columns are left as they are, and so is a cell no record covers.
 */
export function blankStatementCells(
  row: Record<string, unknown>,
  rule: {
    rowKey: string;
    finalRead: boolean;
    receipts: readonly TableReceipt[];
    given: ReadonlySet<string>;
    held: ReadonlySet<string>;
    adminHeld: ReadonlySet<string>;
    /** Columns whose series this final document's reader refused. */
    refused?: ReadonlySet<string>;
    documentId?: string | null;
  }
): Array<StatementColumn | BalanceColumn> {
  const refusedHere = (column: string): boolean => {
    if (!rule.refused?.has(column)) return false;
    const printers = rule.receipts.filter((r) => r.rowKey === rule.rowKey && r.fieldName === column);
    return (
      printers.length > 0 &&
      printers.every((r) => r.document.docType === 'DRHP' || r.document.documentId === rule.documentId)
    );
  };
  const blanked = [...STATEMENT_COLUMNS, ...BALANCE_COLUMNS].filter(
    (c) =>
      !rule.adminHeld.has(c) &&
      row[c] !== null &&
      row[c] !== undefined &&
      (rule.held.has(statementCell(rule.rowKey, c)) ||
        (rule.finalRead && !rule.given.has(c) && (printedOnlyByDraftCell(rule.receipts, rule.rowKey, c) || refusedHere(c))))
  );
  for (const column of blanked) row[column] = null;
  return blanked;
}

export const hasNoStatementFigure = (row: Record<string, unknown>): boolean =>
  [...STATEMENT_COLUMNS, ...BALANCE_COLUMNS].every((c) => row[c] === null || row[c] === undefined);
