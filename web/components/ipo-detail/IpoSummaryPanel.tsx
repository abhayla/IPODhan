import { BrokerButton } from '@/components/affiliate/BrokerButton';
import { affiliateConfig } from '@/lib/config/affiliate-links';
import type { RibbonCell } from '@/components/ipo-detail/FactRibbon';

interface IpoSummaryPanelProps {
  statusLabel: string;
  /** Same cells as the fact ribbon, so a value has one source. */
  cells: RibbonCell[];
  nextDate: string | null;
  links: { id: string; label: string }[];
  /** Set only while the reader can still act (OPEN or UPCOMING); same broker button and disclaimer as the Apply section. */
  applyIpoId?: string;
}

/** Desktop-only sticky summary beside the page, with every ribbon cell; the ribbon covers narrower screens. */
export function IpoSummaryPanel({ statusLabel, cells, nextDate, links, applyIpoId }: IpoSummaryPanelProps) {
  const broker = applyIpoId ? affiliateConfig.brokers.find((b) => b.id === 'zerodha') : undefined;
  const shown = cells.filter((c) => c.value !== 'N/A');

  return (
    <aside
      aria-label="Summary"
      data-testid="ipo-summary-panel"
      className="sticky top-32 hidden self-start rounded-lg border bg-card p-4 lg:block"
    >
      <span className="inline-block rounded-full bg-muted px-3 py-1 text-xs font-semibold">{statusLabel}</span>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        {shown.map((c) => (
          <div key={c.label} className={`rounded-md bg-muted/50 px-3 py-2 ${c.label === 'Price Band' || c.label === 'Open–Close' ? 'col-span-2' : ''}`}>
            <dt className="text-xs text-muted-foreground">{c.label}</dt>
            <dd className="text-base font-semibold tabular-nums">{c.value}</dd>
          </div>
        ))}
        {nextDate && (
          <div className="col-span-2 rounded-md bg-muted/50 px-3 py-2">
            <dt className="text-xs text-muted-foreground">Next date</dt>
            <dd className="text-base font-semibold">{nextDate}</dd>
          </div>
        )}
      </dl>
      {broker && (
        <div className="mt-3" data-testid="ipo-summary-apply">
          <BrokerButton broker={broker} source="ipo_detail" ipoId={applyIpoId} size="lg" className="min-h-[44px] w-full" />
          <p className="mt-2 text-xs text-muted-foreground">{affiliateConfig.disclaimer.shortText}</p>
        </div>
      )}
      <nav aria-label="Jump to section" className="mt-3 grid gap-1">
        {links.map((l) => (
          <a key={l.id} href={`#${l.id}`} className="flex min-h-[44px] items-center rounded-md px-2 text-sm font-medium hover:bg-muted">
            {l.label}
          </a>
        ))}
      </nav>
    </aside>
  );
}
