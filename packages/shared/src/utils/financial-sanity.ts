/**
 * Impossible or contradicting financial figures. One pure check, used by the offer-document writer
 * (a figure that fails is not stored) and by the pages and public APIs (a stored figure that fails is
 * not shown). A failing figure becomes null, never a corrected guess.
 */

/** No share earns a lakh of rupees; a figure this size on an EPS row is a share count. */
const EPS_ABS_MAX = 100_000;
/** No company filing an IPO has fewer equity shares than this, so profit / EPS below it is a misread. */
const MIN_IMPLIED_SHARES = 10_000;
/** Figures this close to zero say nothing about their sign (rounding). */
const SIGN_NOISE = 0.05;
const RETURN_PCT_MAX = 200;
const NET_WORTH_TO_INCOME_MAX = 100;
const TOTAL_INCOME_FLOOR_OF_REVENUE = 0.9;
/** A lender's operating cash flow can be several times its income; same limits as extract_filing.py. */
const OCF_TO_INCOME_MAX = 20;
const OCF_TO_PROFIT_MAX = 500;
/** Total income this far above revenue, in a company whose other years agree, means a misread. */
const TOTAL_INCOME_JUMP_OF_REVENUE = 2;
const TOTAL_INCOME_USUAL_OF_REVENUE = 1.2;

const RUPEES_PER_UNIT: Record<string, number> = { RUPEES: 1, LAKH: 1e5, MILLION: 1e6, CRORE: 1e7 };

export interface SanityContext {
  /** Upper end of the price band in rupees, when known. */
  priceCap?: number | null;
  /** Other rows of the same IPO (stored, or incoming) that help judge the rows being checked. */
  scaleRows?: readonly StatementFigures[];
}

export interface DroppedFigure {
  fiscalYear: number | null;
  field: string;
  reason: string;
}

type Figure = string | number | null | undefined;

export interface StatementFigures {
  fiscalYear?: number | null;
  unit?: string | null;
  revenue?: Figure;
  totalIncome?: Figure;
  pat?: Figure;
  netWorth?: Figure;
  epsBasic?: Figure;
  epsDiluted?: Figure;
  opCashFlow?: Figure;
}

function num(v: Figure): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function epsProblem(eps: number, ctx: SanityContext): string | null {
  if (Math.abs(eps) >= EPS_ABS_MAX) return 'eps_is_share_count_sized';
  const cap = num(ctx.priceCap);
  if (cap !== null && cap > 0 && Math.abs(eps) > cap) return 'eps_above_issue_price';
  return null;
}

function rupees(row: StatementFigures, field: keyof StatementFigures): number | null {
  const v = num(row[field] as Figure);
  return v === null ? null : v * (RUPEES_PER_UNIT[(row.unit ?? '').toUpperCase()] ?? 1);
}

function largest(rows: readonly StatementFigures[], fields: Array<keyof StatementFigures>): number {
  return Math.max(0, ...rows.flatMap((r) => fields.map((f) => Math.abs(rupees(r, f) ?? 0))));
}

/** Total income over revenue, or null when the row does not carry both. */
function incomeRatio(row: StatementFigures): number | null {
  const revenue = num(row.revenue);
  const totalIncome = num(row.totalIncome);
  return revenue !== null && revenue > 0 && totalIncome !== null ? totalIncome / revenue : null;
}

/**
 * Checks that need the other years: a cash flow out of all proportion to the company (or with nothing
 * to size it by) blanks the whole series, since one bad year means the row was misread.
 */
function checkAcrossYears<T extends StatementFigures>(
  rows: T[],
  others: readonly StatementFigures[],
  drop: (row: T, field: keyof StatementFigures, reason: string) => void
): void {
  const all = [...rows, ...others];
  const usual = all.some((r) => {
    const ratio = incomeRatio(r);
    return ratio !== null && ratio <= TOTAL_INCOME_USUAL_OF_REVENUE;
  });
  for (const row of rows) {
    const ratio = incomeRatio(row);
    if (usual && ratio !== null && ratio > TOTAL_INCOME_JUMP_OF_REVENUE) {
      // Which of the two was misread is not known.
      drop(row, 'revenue', 'total_income_far_above_revenue');
      drop(row, 'totalIncome', 'total_income_far_above_revenue');
    }
  }

  const income = largest(all, ['revenue', 'totalIncome']);
  const limit = income > 0 ? income * OCF_TO_INCOME_MAX : largest(all, ['pat']) * OCF_TO_PROFIT_MAX;
  const reason = limit === 0 ? 'cash_flow_with_nothing_to_size_it' : 'cash_flow_out_of_scale';
  const outOfScale = limit === 0 || largest(rows, ['opCashFlow']) > limit;
  for (const row of rows) {
    if (outOfScale) drop(row, 'opCashFlow', reason);
    // A year with no revenue or profit of its own stays unproven beside years that have them.
    else if (!all.some((r) => r.fiscalYear === row.fiscalYear && largest([r], ['revenue', 'totalIncome', 'pat']) > 0)) {
      drop(row, 'opCashFlow', 'cash_flow_with_nothing_to_size_it');
    }
  }
}

export function sanitizeStatementRows<T extends StatementFigures>(
  rows: readonly T[],
  ctx: SanityContext
): { rows: T[]; dropped: DroppedFigure[] } {
  const dropped: DroppedFigure[] = [];
  const out = rows.map((row) => {
    const clean = { ...row } as Record<string, unknown>;
    const drop = (field: keyof StatementFigures, reason: string) => {
      if (clean[field] === null || clean[field] === undefined) return;
      clean[field] = null;
      dropped.push({ fiscalYear: row.fiscalYear ?? null, field, reason });
    };

    const revenue = num(row.revenue);
    let totalIncome = num(row.totalIncome);
    const pat = num(row.pat);
    const netWorth = num(row.netWorth);

    if (revenue !== null && revenue < 0) drop('revenue', 'negative_income');
    if (totalIncome !== null && totalIncome < 0) drop('totalIncome', 'negative_income');
    else if (totalIncome !== null && revenue !== null && totalIncome < revenue * TOTAL_INCOME_FLOOR_OF_REVENUE) {
      drop('totalIncome', 'total_income_below_revenue');
      totalIncome = null;
    }

    const income = Math.max(totalIncome ?? 0, revenue ?? 0);
    if (netWorth !== null && income > 0 && netWorth > income * NET_WORTH_TO_INCOME_MAX) {
      drop('netWorth', 'net_worth_far_above_income');
    } else if (netWorth !== null && netWorth > 0 && pat !== null && pat > (netWorth * RETURN_PCT_MAX) / 100) {
      drop('netWorth', 'return_on_net_worth_above_200_pct');
      // With no income figure to vouch for the profit, either of the two may be the wrong one.
      if (!(income > 0 && pat <= income)) drop('pat', 'return_on_net_worth_above_200_pct');
    }

    const perRupee = RUPEES_PER_UNIT[(row.unit ?? '').toUpperCase()];
    for (const field of ['epsBasic', 'epsDiluted'] as const) {
      const eps = num(row[field]);
      if (eps === null) continue;
      let reason = epsProblem(eps, ctx);
      if (!reason && pat !== null && eps !== 0) {
        const crore = perRupee ? (pat * perRupee) / 1e7 : null;
        if (crore !== null && Math.abs(crore) >= SIGN_NOISE && Math.abs(eps) >= SIGN_NOISE && eps > 0 !== crore > 0) {
          reason = 'eps_sign_contradicts_profit';
        } else if (perRupee && pat !== 0 && Math.abs((pat * perRupee) / eps) < MIN_IMPLIED_SHARES) {
          reason = 'eps_implies_too_few_shares';
        }
      }
      if (reason) drop(field, reason);
    }
    return clean as T;
  });
  checkAcrossYears(out, ctx.scaleRows ?? [], (row, field, reason) => {
    const clean = row as Record<string, unknown>;
    if (clean[field] === null || clean[field] === undefined) return;
    clean[field] = null;
    dropped.push({ fiscalYear: row.fiscalYear ?? null, field, reason });
  });
  return { rows: out, dropped };
}

export interface RatioFigures {
  eps?: Figure;
  preIpoEps?: Figure;
  postIpoEps?: Figure;
  ronw?: Figure;
  roe?: Figure;
  netWorth?: Figure;
  profitFy2022?: Figure;
  profitFy2023?: Figure;
  profitFy2024?: Figure;
  revenueFy2022?: Figure;
  revenueFy2023?: Figure;
  revenueFy2024?: Figure;
  totalIncomeFy2022?: Figure;
  totalIncomeFy2023?: Figure;
  totalIncomeFy2024?: Figure;
}

export interface RatioContext extends SanityContext {
  /** The IPO's stored statement rows: a net worth they refuse is refused here too. */
  statements?: readonly StatementFigures[];
}

/** `financial_data.netWorth` is in crores. */
function netWorthFails(data: RatioFigures, netWorth: number, statements: readonly StatementFigures[]): boolean {
  const largest = (values: Figure[]) => Math.max(0, ...values.map((v) => num(v) ?? 0));
  const income = largest([
    data.totalIncomeFy2022, data.totalIncomeFy2023, data.totalIncomeFy2024,
    data.revenueFy2022, data.revenueFy2023, data.revenueFy2024,
  ]);
  if (income > 0 && netWorth > income * NET_WORTH_TO_INCOME_MAX) return true;
  const profit = largest([data.profitFy2022, data.profitFy2023, data.profitFy2024]);
  if (netWorth > 0 && profit > (netWorth * RETURN_PCT_MAX) / 100) return true;

  return sanitizeStatementRows(statements, {}).dropped.some((d) => {
    if (d.field !== 'netWorth') return false;
    const row = statements.find((r) => (r.fiscalYear ?? null) === d.fiscalYear);
    const perRupee = RUPEES_PER_UNIT[(row?.unit ?? '').toUpperCase()];
    const refused = num(row?.netWorth);
    return refused !== null && !!perRupee && Math.abs((refused * perRupee) / 1e7 - netWorth) <= 0.01;
  });
}

/** The single-value figures of `financial_data`. */
export function sanitizeFinancialRatios<T extends RatioFigures>(data: T | null, ctx: RatioContext): T | null {
  if (!data) return data;
  const clean = { ...data } as Record<string, unknown>;
  for (const field of ['eps', 'preIpoEps', 'postIpoEps'] as const) {
    const v = num(data[field]);
    if (v !== null && epsProblem(v, ctx)) clean[field] = null;
  }
  for (const field of ['ronw', 'roe'] as const) {
    const v = num(data[field]);
    if (v !== null && Math.abs(v) > RETURN_PCT_MAX) clean[field] = null;
  }
  const netWorth = num(data.netWorth);
  if (netWorth !== null && netWorthFails(data, netWorth, ctx.statements ?? [])) clean.netWorth = null;
  return clean as T;
}
