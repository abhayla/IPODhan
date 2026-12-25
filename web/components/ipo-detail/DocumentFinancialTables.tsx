import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import type { FinancialStatementRow } from '@ipodhan/shared/repositories/financial-statements-repository';
import { documentFinancialColumns, type DocumentMetricKey } from '@/lib/ipo-detail/document-financials';
import { figureSourceNote } from '@/lib/ipo-detail/figure-source-note';
import type { FigureSource } from '@ipodhan/shared/utils/final-figures';

const TABLES: { title: string; group: 'ratio' | 'money' }[] = [
  { title: 'Ratios', group: 'ratio' },
  { title: 'Balance sheet', group: 'money' },
];

/** Stored statement figures (offer document or second-site fill). A value it does not give stays blank; nothing renders without one. */
export function DocumentFinancialTables({
  rows,
  source = 'UNCONFIRMED',
}: {
  rows: readonly FinancialStatementRow[];
  source?: FigureSource;
}) {
  const { columns, metrics } = documentFinancialColumns(rows);
  if (metrics.length === 0) return null;
  const bases = Array.from(new Set(columns.map((c) => c.basis)));
  const oneBasis = bases.length === 1 ? bases[0] : null;

  return (
    <Card className="min-w-0" data-testid="document-financial-tables">
      <CardHeader>
        <CardTitle>Ratios and balance sheet</CardTitle>
        <p className="text-sm text-muted-foreground mt-1">
          {oneBasis ? `${oneBasis} basis. ` : ''}{figureSourceNote(source)} A dash means we could not confirm a value.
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
                          {v ?? '—'}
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
