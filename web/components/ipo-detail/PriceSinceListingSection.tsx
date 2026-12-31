/**
 * Share price after listing (listed IPOs only). End-of-day figures from the exchange daily files, always under the date
 * of the price. No recommendation wording.
 */
import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LineChart } from 'lucide-react';
import type { PriceSinceListing, ShareActionSinceListing } from '@ipodhan/shared/utils/price-since-listing';

interface Props {
  price: PriceSinceListing;
}

const rupees = (v: number): string =>
  `₹${v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number, format: (n: number) => string): string =>
  `${v > 0 ? '+' : v < 0 ? '−' : ''}${format(Math.abs(v))}`;
const percent = (v: number): string => `${v.toFixed(2)}%`;
const day = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const colour = (v: number): string => (v > 0 ? 'text-green-700' : v < 0 ? 'text-red-700' : '');

function Tile({ label, value, note, tone }: { label: string; value: string; note?: React.ReactNode; tone?: string }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={`text-lg font-bold tabular-nums ${tone ?? ''}`}>{value}</p>
      {note}
    </div>
  );
}

function PriceChart({ points, issuePrice }: { points: NonNullable<PriceSinceListing['chart']>; issuePrice: number | null }) {
  const width = 300;
  const height = 70;
  const pad = 6;
  const values = points.map((p) => p.close).concat(issuePrice === null ? [] : [issuePrice]);
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const x = (i: number) => pad + (i * (width - 2 * pad)) / (points.length - 1);
  const y = (v: number) => height - pad - ((v - min) * (height - 2 * pad)) / span;
  return (
    <figure className="mt-4">
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
        aria-label={`Closing price from ${day(points[0].date)} to ${day(points[points.length - 1].date)}`}
        className="h-20 w-full rounded-md bg-muted">
        {issuePrice !== null && (
          <line x1="0" x2={width} y1={y(issuePrice)} y2={y(issuePrice)} className="stroke-muted-foreground" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        )}
        <polyline fill="none" className="stroke-primary" strokeWidth="2" vectorEffect="non-scaling-stroke"
          points={points.map((p, i) => `${x(i).toFixed(1)},${y(p.close).toFixed(1)}`).join(' ')} />
      </svg>
      <figcaption className="mt-1 text-xs text-muted-foreground">
        Daily close, {day(points[0].date)} to {day(points[points.length - 1].date)}.
        {issuePrice !== null && ' The dashed line is the issue price.'}
      </figcaption>
    </figure>
  );
}

export function PriceSinceListingSection({ price }: Props) {
  const { issuePrice, dayChange, dayChangePercent, changeSinceIssuePercent: sinceIssue, sinceListing } = price;
  return (
    <Card data-testid="price-since-listing">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LineChart className="h-5 w-5" />
          Share price after listing
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          End-of-day {price.exchange} price, {day(price.date)}.
          {price.noTradeSince && ' No trade recorded since then.'}
        </p>
        {price.shareAction && (
          <p className="text-sm text-muted-foreground" data-testid="share-action-note">
            {price.shareAction.note}, ex-date {day(price.shareAction.exDate)}. The share price is no longer comparable with the
            issue price, so the change since issue is not shown.
          </p>
        )}
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
          <Tile label="Last price" value={rupees(price.close)} note={dayChange !== null && dayChangePercent !== null && (
            <p className={`text-xs ${colour(dayChange)}`}>
              {signed(dayChange, rupees)} ({signed(dayChangePercent, percent)}) that day
            </p>
          )} />
          {issuePrice !== null && <Tile label="Issue price" value={rupees(issuePrice)} />}
          {sinceIssue !== null && <Tile label="Change since issue" value={signed(sinceIssue, percent)} tone={colour(sinceIssue)} />}
          <Tile label="Day range" value={`${rupees(price.dayLow)} – ${rupees(price.dayHigh)}`} />
          {sinceListing && (
            <Tile label="Since listing" value={`${rupees(sinceListing.low)} – ${rupees(sinceListing.high)}`}
              note={<p className="text-xs text-muted-foreground">low – high</p>} />
          )}
        </div>
        {price.chart && <PriceChart points={price.chart} issuePrice={issuePrice} />}
        {price.volume !== null && (
          <p className="mt-3 text-sm text-muted-foreground">Volume {price.volume.toLocaleString('en-IN')} shares.</p>
        )}
      </CardContent>
    </Card>
  );
}

/** Stands where the price block would be when no daily price is shown after a split or bonus (OD-282). */
export function ShareActionNotice({ action }: { action: ShareActionSinceListing }) {
  return (
    <p className="rounded-md border bg-muted p-3 text-sm text-muted-foreground" data-testid="share-action-notice">
      {action.note}, ex-date {day(action.exDate)}. Current price and gain since issue are not shown after it, because they are
      not comparable with the issue price.
    </p>
  );
}
