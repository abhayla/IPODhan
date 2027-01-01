import { formatIssueSizeCrores } from '@/lib/utils';
import { aboutShares, type ExpectedShares } from '@/lib/ipo-detail/expected-shares';
import { isFixedPriceIssue, issueTypeLabel, listingAtLabel, saleType, splitExcludesMarketMaker, splitMatchesIssueSize } from '@/lib/ipo-detail/issue-facts';

interface IssueFactsCardsProps {
  /** Marks by row label, for a row whose source differs from the block's line. */
  marks?: Record<string, string>;
  calculatedWords?: string;
  /** "From the (draft) offer document" for a printed net offer; null claims no origin. */
  netOfferPrintedSource?: string | null;
  segment: string | null;
  issueSize: number | null;
  issueType: string | null;
  faceValue: number | null;
  freshIssueSize: number | null;
  offerForSaleSize: number | null;
  /** SME only: shares reserved for the market maker, and the price the split is valued at. */
  marketMakerShares?: number | null;
  capPrice?: number | null;
  /** The page's own answer (issue type, else one stored price). */
  fixedPrice?: boolean;
  /** Mainboard-only rows; null hides the row. */
  employeeDiscount: number | null;
  exchanges: string[] | null;
  /** Share counts, from the offer document or Chittorgarh; the page passes them only while their switch is on. */
  shareCounts?: { issue: number | null; preIssue: number | null; postIssue: number | null } | null;
  /** Counts worked out at the upper price where the document prints none; null leaves them out. */
  expected?: ExpectedShares | null;
  /** Worked out from the reserved portions; null leaves the row out. */
  netOfferShares?: number | null;
  /** The figure is the offer document's own "Net Offer" row, not our subtraction. */
  netOfferPrinted?: boolean;
  /** Shown for a LISTED issue only. */
  isin: string | null;
}

type Row = { label: string; value: string; note?: string };

function Card({ title, id, rows }: { title: string; id: string; rows: Row[] }) {
  if (rows.length === 0) return null;
  return (
    <section className="ds-card" aria-labelledby={id}>
      <h2 id={id} className="ds-card-title">{title}</h2>
      <dl>
        {rows.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-4 border-b border-border py-2 last:border-b-0">
            <dt className="text-[13px] text-muted-foreground">{r.label}</dt>
            <dd className="text-right text-[13px] font-semibold tabular-nums">
              {r.value}
              {r.note && <small className="block text-[11px] font-normal text-muted-foreground">{r.note}</small>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const crore = (n: number | null): string | null => {
  if (!n) return null;
  const t = formatIssueSizeCrores(n);
  return t === 'N/A' ? null : t.replace(' Crores', ' Cr');
};

/** Blocks 4a and 4b: what the issue is and how it is split. A row with no value is left out. */
export function IssueFactsCards(p: IssueFactsCardsProps) {
  const marked = (rows: Row[]) => rows.map((r) => (p.marks?.[r.label] ? { ...r, value: `${r.value} ${p.marks[r.label]}` } : r));
  const mainboard = p.segment !== 'SME';
  const sale = saleType(p.issueSize, p.freshIssueSize, p.offerForSaleSize);
  const listAt = listingAtLabel(p.exchanges, p.segment);
  const issue: Row[] = [
    p.faceValue ? { label: 'Face value', value: `₹${p.faceValue.toLocaleString('en-IN')} per share` } : null,
    sale ? { label: 'Sale type', value: sale } : null,
    issueTypeLabel(p.issueType) ? { label: 'Issue type', value: issueTypeLabel(p.issueType) as string } : null,
    mainboard && p.employeeDiscount ? { label: 'Employee discount', value: `₹${p.employeeDiscount.toLocaleString('en-IN')} per share` } : null,
    listAt ? { label: 'Listing at', value: listAt } : null,
    p.isin ? { label: 'ISIN', value: p.isin } : null,
  ].filter((r): r is Row => r !== null);
  const exMarketMaker = splitExcludesMarketMaker({
    segment: p.segment,
    issueSize: p.issueSize,
    fresh: p.freshIssueSize,
    ofs: p.offerForSaleSize,
    marketMakerShares: p.marketMakerShares ?? null,
    capPrice: p.capPrice ?? null,
  });
  const showSplit = exMarketMaker || splitMatchesIssueSize(p.issueSize, p.freshIssueSize, p.offerForSaleSize);
  const splitNote = exMarketMaker ? 'Excludes the market maker portion' : undefined;
  const freshText = showSplit ? crore(p.freshIssueSize) : null;
  const ofsText = showSplit ? crore(p.offerForSaleSize) : null;
  const structure: Row[] = [
    { label: 'Issue size', value: crore(p.issueSize) },
    freshText ? { label: 'Fresh issue', value: freshText, note: splitNote } : null,
    ofsText ? { label: 'Offer for sale', value: ofsText } : null,
  ].filter((r): r is Row => r !== null && r.value !== null) as Row[];
  const countRow = (label: string, n: number | null | undefined, suffix = '', note?: string) => {
    if (n) structure.push({ label, value: `${n.toLocaleString('en-IN')}${suffix}`, note });
  };
  // Where the offer is a rupee amount, these two counts move with the price the issue settles at.
  const fixed = p.fixedPrice ?? isFixedPriceIssue(p.issueType, null, null);
  const priceNote = fixed ? undefined : 'At the upper price';
  countRow('Issue size in shares', p.shareCounts?.issue, ' shares', priceNote);
  countRow('Shares before the issue', p.shareCounts?.preIssue);
  countRow('Shares after the issue', p.shareCounts?.postIssue, '', priceNote);
  if (p.expected) {
    const note = `Calculated by IPODhan: expected at the ${fixed ? 'issue' : 'upper'} price of ₹${p.expected.price.toLocaleString('en-IN')}`;
    structure.push({ label: 'Fresh issue shares', value: aboutShares(p.expected.fresh), note });
    if (p.expected.afterIssue) structure.push({ label: 'Shares after the issue', value: aboutShares(p.expected.afterIssue), note });
  }
  if (p.netOfferShares) {
    structure.push({
      label: 'Net offer to public',
      value: `${p.netOfferShares.toLocaleString('en-IN')} shares`,
      note: p.netOfferPrinted ? p.netOfferPrintedSource?.replace('From', 'Printed in') : `${p.calculatedWords ?? 'Calculated by IPODhan'}: issue shares less reserved portions`,
    });
  }
  if (issue.length === 0 && structure.length === 0) return null;
  return (
    <div className="grid gap-5 lg:grid-cols-2" data-testid="issue-facts">
      <Card title="Issue" id="issue-h" rows={marked(issue)} />
      <Card title="Size and structure" id="structure-h" rows={marked(structure)} />
    </div>
  );
}
