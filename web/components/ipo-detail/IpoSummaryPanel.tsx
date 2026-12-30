'use client';

import { biddingEnded } from '@ipodhan/shared/utils/bidding-cutoff';
import { useCutoffNow } from '@/components/listing/ipo-status';
import { BrokerButton } from '@/components/affiliate/BrokerButton';
import { affiliateConfig } from '@/lib/config/affiliate-links';

export interface RibbonCell {
  label: string;
  value: string;
}

/** The three facts the side panel repeats from the IPO details block. */
const PANEL_LABELS = new Set(['Price band', 'Issue price', 'Min. Investment', 'Lot Size']);

interface IpoSummaryPanelProps {
  statusLabel: string;
  /** Same cells as the fact ribbon, so a value has one source. */
  cells: RibbonCell[];
  links: { id: string; label: string }[];
  /** Set only while the reader can still act (OPEN or UPCOMING); same broker button and disclaimer as the Apply section. */
  applyIpoId?: string;
  /** With the IPO own cut-off, lets an open page turn Closed when bidding ends (requirement 9.3). */
  closeDate?: string | null;
  upiCutoffTime?: string | null;
}

/** Desktop-only sticky summary beside the page, with every ribbon cell; the ribbon covers narrower screens. */
export function IpoSummaryPanel({ statusLabel: servedLabel, cells, links, applyIpoId: servedApplyId, closeDate, upiCutoffTime }: IpoSummaryPanelProps) {
  const now = useCutoffNow();
  const over = /^open/i.test(servedLabel) && !!closeDate && now != null && biddingEnded(String(closeDate), now, upiCutoffTime);
  const statusLabel = over ? 'Closed' : servedLabel;
  const applyIpoId = over ? undefined : servedApplyId;
  const broker = applyIpoId ? affiliateConfig.brokers.find((b) => b.id === 'zerodha') : undefined;
  const shown = cells.filter((c) => PANEL_LABELS.has(c.label) && c.value !== 'TBA' && c.value !== 'N/A');

  return (
    <aside
      aria-label="Summary"
      data-testid="ipo-summary-panel"
      className="ds-card sticky top-32 hidden self-start lg:block"
    >
      <span className={`inline-block rounded-full px-3 py-1 text-xs font-bold ${/^open/i.test(statusLabel) ? 'bg-ok-soft text-ok' : 'bg-brand-soft text-primary'}`}>{statusLabel}</span>
      <dl className="mt-3 grid grid-cols-2 gap-2">
        {shown.map((c) => (
          <div key={c.label} className={`ds-tile ${c.label === 'Price band' || c.label === 'Issue price' ? 'col-span-2' : ''}`}>
            <dt className="ds-tile-label">{c.label}</dt>
            <dd className="text-lg font-bold leading-tight tabular-nums">{c.value}</dd>
          </div>
        ))}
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
