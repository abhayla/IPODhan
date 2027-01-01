import { CURRENT_QUOTE_DELAY_MINUTES } from '@ipodhan/shared/utils/current-quote';
import { formatInIst } from '@/lib/utils/date-formatter';

interface Props {
  asOf?: string | null;
  isLast?: boolean;
  /** An admin's price, not an exchange quote: only its own time is shown, and only when it has one. */
  isHeld?: boolean;
}

/** Requirement 10.7: the lines under a share price. A current quote is delayed; a last price only carries its date. */
export function QuoteStamp({ asOf, isLast, isHeld }: Props) {
  const label = isLast ? 'Last price' : isHeld ? null : `Delayed ${CURRENT_QUOTE_DELAY_MINUTES} min`;
  let when: string | null = null;
  if (asOf) when = isLast ? `on ${formatInIst(asOf, 'd MMM yyyy')}` : `as of ${formatInIst(asOf, 'd MMM HH:mm')} IST`;
  else if (isLast) when = 'date not recorded';
  if (!label && !when) return null;
  return (
    <span className="block whitespace-nowrap text-xs font-normal text-muted-foreground" data-testid="quote-stamp">
      {label ? <span className="block">{label}</span> : null}
      {when ? <span className="block">{when}</span> : null}
    </span>
  );
}
