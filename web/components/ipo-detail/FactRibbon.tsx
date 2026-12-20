/**
 * Fact Ribbon — the Zerodha-style KPI strip (spec G4/D2,
 * docs/13-components/UI-SPEC-REFERENCE-PARITY.md). One bordered card divided
 * into equal cells: label 12/500 muted over value 18/600. Replaces the three
 * oversized stat cards on the IPO detail page. Desktop: one row (≤8 cells);
 * mobile: 2×3 grid showing the six priority cells.
 */

import { cn } from '@/lib/utils';

export interface RibbonCell {
  label: string;
  value: string;
  /** 'gain' | 'loss' colors the value; undefined = plain (the only colored cell should be GMP) */
  tone?: 'gain' | 'loss';
  /** Hidden on mobile when true (spec D2: mobile shows six priority cells) */
  mobileHidden?: boolean;
  // OD-61 (owner, 2026-09-18): there is deliberately NO `disputed` prop.
  // T-328 added one, and this component rendered an "Under verification"
  // marker from it — that was a reader seeing a cross-source disagreement,
  // which OD-61 forbids outright ("keep everything admin only... no user
  // should see any disagreement"). Disputes live on /admin/conflicts.
  // Re-adding a dispute signal here needs an owner decision, not a PR.
}

interface FactRibbonProps {
  cells: RibbonCell[];
}

export function FactRibbon({ cells }: FactRibbonProps) {
  if (cells.length === 0) return null;

  return (
    <section aria-label="Key facts" className="ds-card">
      <h2 className="ds-card-title">Key facts</h2>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-8">
      {cells.map((cell) => (
        <div
          key={cell.label}
          className={cn('ds-tile', cell.label === 'Price Band' && 'col-span-2 sm:col-span-1', cell.mobileHidden && 'hidden lg:block')}
        >
          <p className="ds-tile-label">
            {cell.label}
          </p>
          <p
            className={cn(
              'ds-tile-value',
              cell.tone === 'gain' && 'text-ok',
              cell.tone === 'loss' && 'text-red-700'
            )}
          >
            {cell.value}
          </p>
        </div>
      ))}
      </div>
    </section>
  );
}
