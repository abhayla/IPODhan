import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { FinancialStatementRow } from '@ipodhan/shared/repositories/financial-statements-repository';
import { statementCellKey } from '@/lib/services/provenance-field-groups';
import { documentFinancialColumns, type DocumentMetricKey } from '@/lib/ipo-detail/document-financials';

const TABLES: { title: string; group: 'ratio' | 'money' }[] = [
  { title: 'Ratios', group: 'ratio' },
  { title: 'Balance sheet', group: 'money' },
];

/** Stored statement figures (the offer document, plus the public-source fill). A value it does not give stays blank; nothing renders without one. */
export function DocumentFinancialTables({
  rows,
  publicCells = new Set<string>(),
}: {
  rows: readonly FinancialStatementRow[];
  /** Cells a second site filled (`rowKey|column`): each carries the mark the line above explains. */
  publicCells?: ReadonlySet<string>;
}) {
  const { columns, metrics } = documentFinancialColumns(rows);
  if (metrics.length === 0) return null;
  const bases = Array.from(new Set(columns.map((c) => c.basis)));
  const oneBasis = bases.length === 1 ? bases[0] : null;
  const isPublic = (row: FinancialStatementRow, key: string) => publicCells.has(statementCellKey(row.fiscalYear, row.basis, key));
  const anyPublic = metrics.some((m) => columns.some((c, i) => m.values[i] !== null && isPublic(c.row, m.key)));

  return (
    <Card className="min-w-0" data-testid="document-financial-tables">
      <CardHeader>
        <CardTitle>Ratios and balance sheet</CardTitle>
        <p className="text-sm text-muted-foreground mt-1">
          {oneBasis ? `${oneBasis} basis. ` : ''}From the offer document.{anyPublic ? ' † From public sources.' : ''} A dash means we could not confirm a value.
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        {TABLES.map(({ title, group }) => {
          const shown = metrics.filter((m) => m.group === group);
          if (shown.length === 0) return null;
          return (
            <div key={group} className="overflow-x-auto" role="region" aria-label={title} tabIndex={0}>
              <table className="w-full text-[13px]">
                <caption className="text-left text-sm font-semibold mb-3">{title}</caption>
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th scope="col" className="px-1.5 py-[7px] text-left text-[11px] font-semibold text-muted-foreground">
                      Metric
                    </th>
                    {columns.map((c) => (
                      <th
                        key={c.row.fiscalYear}
                        scope="col"
                        className="px-1.5 py-[7px] text-right text-[11px] font-semibold text-muted-foreground whitespace-nowrap"
                      >
                        {c.label}
                        {!oneBasis && c.basis ? <span className="block font-normal">{c.basis}</span> : null}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((m: { key: DocumentMetricKey; label: string; values: (string | null)[] }) => (
                    <tr key={m.key} className="border-b last:border-0">
                      <th scope="row" className="px-1.5 py-[7px] text-left font-normal">
                        {m.label}
                      </th>
                      {m.values.map((v, i) => (
                        <td key={columns[i].row.fiscalYear} className="px-1.5 py-[7px] text-right font-medium">
                          {v ?? '—'}{v !== null && isPublic(columns[i].row, m.key) ? ' †' : ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
