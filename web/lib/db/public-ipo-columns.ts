import { getTableColumns } from 'drizzle-orm';
import { ipos } from '@ipodhan/shared/db/schema';
import { RETIRED_IPO_COLUMNS, type RetiredIpoColumn } from './retired-ipo-columns';

// OD-172: every full-row read of `ipos` in the web app selects these columns, so the
// retired GMP columns are never fetched, cached, spread into a response or passed as
// props. Omitting them at the query is what makes a later `...row` safe.
const ALL_IPO_COLUMNS = getTableColumns(ipos);

export const PUBLIC_IPO_COLUMNS = Object.fromEntries(
  Object.entries(ALL_IPO_COLUMNS).filter(
    ([key]) => !(RETIRED_IPO_COLUMNS as readonly string[]).includes(key),
  ),
) as Omit<typeof ALL_IPO_COLUMNS, RetiredIpoColumn>;
