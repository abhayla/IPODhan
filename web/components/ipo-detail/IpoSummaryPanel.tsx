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
      className="ds-card sticky top-32 hidden self-start lg:block"
    >
      <span className={`inline-block rounded-full px-3 py-1 text-xs font-bold ${/^open/i.test(statusLabel) ? 'bg-ok-soft text-ok' : 'bg-brand-soft text-primary'}`}>{statusLabel}</span>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        {shown.map((c) => (
          <div key={c.label} className={`ds-tile ${c.label === 'Price Band' || c.label === 'Open–Close' ? 'col-span-2' : ''}`}>
            <dt className="ds-tile-label">{c.label}</dt>
            <dd className="text-lg font-bold leading-tight tabular-nums">{c.value}</dd>
          </div>
        ))}
        {nextDate && (
          <div className="ds-tile col-span-2">
            <dt className="ds-tile-label">Next date</dt>
            <dd className="text-lg font-bold leading-tight">{nextDate}</dd>
          </div>
        )}
      </dl>
      {broker && (
        <div className="mt-3" data-testid="ipo-summary-apply">
          <BrokerButton broker={broker} source="ipo_detail" ipoId={applyIpoId} size="lg" className="min-h-[44px] w-full" />
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">{affiliateConfig.disclaimer.shortText}</p>
        </div>
      )}
      <nav aria-label="Jump to section" className="mt-3 grid gap-1">
        {links.map((l, i) => (
          <a key={l.id} href={`#${l.id}`} className={`flex min-h-[44px] items-center rounded-md px-2 text-[13px] hover:bg-muted ${i === 0 ? 'bg-brand-soft font-semibold text-primary' : 'font-medium'}`}>
            {l.label}
          </a>
        ))}
      </nav>
    </aside>
  );
}
