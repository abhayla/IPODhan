/**
 * Which column of the Chittorgarh KPI table is a yearly figure (E-kpi-part-year-return).
 *
 * The table prints one column per period, a part year first ("Sep 30, 2025" | "Mar 31, 2025"). A return or an EPS is
 * a yearly figure only when its period ends on 31 March. Every reader of the table picks its column here.
 */
const HEADER = /^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(20\d{2})$|^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(20\d{2})$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export interface KpiColumns {
  /** The latest full fiscal year the table prints, and its cell index in a row (the label is cell 0). */
  full: { fiscalYear: number; index: number } | null;
  /** Cell indexes of part-year columns that end after that year: figures the source may have annualised. */
  laterPartYear: number[];
}

export function kpiColumns(header: readonly string[]): KpiColumns {
  const periods = header.slice(1).map((label, i) => {
    const m = label.trim().match(HEADER);
    if (!m) return null;
    const month = MONTHS.indexOf((m[1] ?? m[5]).toLowerCase()) + 1;
    const day = Number(m[2] ?? m[4]);
    const year = Number(m[3] ?? m[6]);
    return month > 0 ? { index: i + 1, key: year * 10000 + month * 100 + day, year, fullYear: month === 3 && day === 31 } : null;
  });
  if (periods.length === 0 || periods.some((p) => p === null)) return { full: null, laterPartYear: [] };
  const read = periods as Array<NonNullable<(typeof periods)[number]>>;
  const years = read.filter((p) => p.fullYear);
  const latest = Math.max(...years.map((p) => p.year));
  const cols = years.filter((p) => p.year === latest);
  if (cols.length !== 1) return { full: null, laterPartYear: [] };
  return {
    full: { fiscalYear: latest, index: cols[0].index },
    laterPartYear: read.filter((p) => !p.fullYear && p.key > cols[0].key).map((p) => p.index),
  };
}
