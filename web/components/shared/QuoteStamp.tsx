import { CURRENT_QUOTE_DELAY_MINUTES } from '@ipodhan/shared/utils/current-quote';
import { formatInIst } from '@/lib/utils/date-formatter';

/** Requirement 10.7: the line under a share price. A current price is delayed; a last price only carries its date. */
export function QuoteStamp({ asOf, isLast }: { asOf?: string | null; isLast?: boolean }) {
  return (
    <span className="block whitespace-nowrap text-xs font-normal text-muted-foreground" data-testid="quote-stamp">
      <span className="block">{isLast ? 'Last price' : `Delayed ${CURRENT_QUOTE_DELAY_MINUTES} min`}</span>
      {asOf ? (
        <span className="block">
          {isLast ? `on ${formatInIst(asOf, 'd MMM yyyy')}` : `as of ${formatInIst(asOf, 'd MMM HH:mm')} IST`}
        </span>
      ) : null}
    </span>
  );
}
