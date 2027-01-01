import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/** One holder class of `ipo_shareholding`. */
export interface ShareholdingRowView {
  holderClass: string;
  sharesPre: number | null;
  pctPre: number | null;
  sharesPost: number | null;
  pctPost: number | null;
}

const percent = (v: number | null) => (v === null ? '—' : `${v.toFixed(2)}%`);
const shares = (v: number | null) => (v === null ? null : v.toLocaleString('en-IN'));

function Cell({ pct, count }: { pct: number | null; count: number | null }) {
  return (
    <td className="px-2 py-2 text-right align-top">
      <span className="font-semibold tabular-nums">{percent(pct)}</span>
      {count !== null && <span className="block text-xs text-muted-foreground tabular-nums">{shares(count)}</span>}
    </td>
  );
}

/** A table that is half there would read as the whole register, so it is shown only when complete. */
export function isCompleteShareholding(rows: ShareholdingRowView[]): boolean {
  return rows.length === 2 && rows.every((r) => r.pctPre !== null);
}

/** Whether the older promoter card has anything left to say once the block replaces its percentages. */
export function showPromoterSection(input: {
  hasPromoterHolding: boolean;
  promoterRows: number;
  acquisitionRanges: number;
  shareholding: ShareholdingRowView[];
}): boolean {
  if (input.promoterRows > 0 || input.acquisitionRanges > 0) return true;
  return input.hasPromoterHolding && !isCompleteShareholding(input.shareholding);
}

export function ShareholdingSection({ rows, fixedPrice = false, sourceNote = null }: {
  rows: ShareholdingRowView[];
  fixedPrice?: boolean;
  /** From the table's stored mark; null claims no origin. */
  sourceNote?: string | null;
}) {
  if (!isCompleteShareholding(rows)) return null;
  const ordered = [...rows].sort((a, b) => Number(a.holderClass.startsWith('Public')) - Number(b.holderClass.startsWith('Public')));
  return (
    <Card id="shareholding" data-testid="shareholding-section">
      <CardHeader>
        <CardTitle>Shareholding before and after the issue</CardTitle>
      </CardHeader>
      <CardContent>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th scope="col" className="py-2 pr-2 text-left font-medium">Holder</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">Before</th>
              <th scope="col" className="px-2 py-2 text-right font-medium">After</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((r) => (
              <tr key={r.holderClass} className="border-b last:border-0">
                <th scope="row" className="py-2 pr-2 text-left font-medium">{r.holderClass}</th>
                <Cell pct={r.pctPre} count={r.sharesPre} />
                <Cell pct={r.pctPost} count={r.sharesPost} />
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-muted-foreground">
          {sourceNote ? `${sourceNote}. ` : ''}{fixedPrice ? '' : '"After" assumes the issue is priced at the top of the band.'}
        </p>
      </CardContent>
    </Card>
  );
}
