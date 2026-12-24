import { BLANK_TEXT } from '@/lib/ipo-detail/blank-reason';

/** A date with no proven reason (OD-312). A page that knows the reason passes its own label. */
export const DATE_AWAITED: string = BLANK_TEXT.UNCONFIRMED;

/** A date is promised only where the step can still happen: never on a listed, withdrawn or delisted IPO. */
export function dateCanStillArrive(status: string | null | undefined): boolean {
  return ['UPCOMING', 'OPEN', 'CLOSED'].includes(String(status));
}
