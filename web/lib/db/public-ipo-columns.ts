import { getTableColumns } from 'drizzle-orm';
import { ipos } from '@ipodhan/shared/db/schema';
import { INTERNAL_IPO_COLUMNS, type InternalIpoColumn } from './internal-ipo-columns';
import { RETIRED_IPO_COLUMNS, type RetiredIpoColumn } from './retired-ipo-columns';

// Every full-row read of `ipos` in the web app selects these columns, so the retired GMP
// columns (OD-172) and the internal source pointers are never fetched, cached, spread into
// a response or passed as props. Omitting them at the query is what makes a later `...row` safe.
const HIDDEN: readonly string[] = [...RETIRED_IPO_COLUMNS, ...INTERNAL_IPO_COLUMNS];

export const PUBLIC_IPO_COLUMNS = Object.fromEntries(
  Object.entries(getTableColumns(ipos)).filter(([key]) => !HIDDEN.includes(key)),
) as Omit<ReturnType<typeof getTableColumns<typeof ipos>>, RetiredIpoColumn | InternalIpoColumn>;
