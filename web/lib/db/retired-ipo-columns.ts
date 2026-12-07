// OD-172 (SEBI PR No. 76/2026): the `ipos` grey-market-premium columns stay in the
// database, unread. Every IPO row the web serves passes through this omission so the
// columns never reach a page, an API body or a client component's props.
export const RETIRED_IPO_COLUMNS = ['gmpPrice', 'gmpPercentageHistorical', 'gmpUpdatedAtHistorical'] as const;

export type RetiredIpoColumn = (typeof RETIRED_IPO_COLUMNS)[number];

export function omitRetiredIpoColumns<T extends object>(row: T): Omit<T, RetiredIpoColumn> {
  const out = { ...row } as Record<string, unknown>;
  for (const column of RETIRED_IPO_COLUMNS) delete out[column];
  return out as Omit<T, RetiredIpoColumn>;
}
