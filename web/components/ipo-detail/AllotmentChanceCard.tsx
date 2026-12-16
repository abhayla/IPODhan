import { istDateIso } from '@/lib/utils/ist-date';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  computeAllotmentChance,
  isAllotmentCardIssue,
  isAllotmentDone,
  formatChancePercent,
  formatOneIn,
  type AllotmentChanceInput,
} from '@/lib/utils/allotment-chance';

/**
 * Retail allotment arithmetic from the final subscription figure. Renders nothing until that figure is final
 * (see computeAllotmentChance). Wording is descriptive only: no advice, no instruction, no forecast.
 */
export function AllotmentChanceCard(
  props: AllotmentChanceInput & {
    allotmentDate?: string | Date | null;
    listingDate?: string | Date | null;
    /** The clock; the page leaves it out and the card reads the current time (tests pass a fixed one). */
    now?: Date;
  },
) {
  if (isAllotmentCardIssue(props)) {
    const todayIst = istDateIso(props.now ?? new Date());
    if (isAllotmentDone({
        allotmentDate: props.allotmentDate,
        listingDate: props.listingDate,
        closeDate: props.closeDate,
        todayIst,
      })) {
      return (
        <p className="text-sm text-gray-600" data-testid="allotment-done-note">
          Allotment done; check status with the registrar.
        </p>
      );
    }
  }
  const chance = computeAllotmentChance(props);
  if (!chance) return null;

  const asAt = new Date(props.snapshotAt as string | Date).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const multiple = chance.multiple.toFixed(2);

  return (
    <section id="allotment-chance" className="scroll-mt-28" data-testid="allotment-chance">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Retail allotment arithmetic</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-gray-700">
          {chance.kind === 'oversubscribed' ? (
            <>
              <p>
                The retail category was subscribed <strong>{multiple} times</strong>. If every retail application was for
                one lot, about{' '}
                {chance.oneIn >= 2 ? (
                  <>
                    <strong data-testid="allotment-chance-one-in">1 in {formatOneIn(chance.oneIn)}</strong> applications (
                    {formatChancePercent(chance.percent)})
                  </>
                ) : (
                  <strong data-testid="allotment-chance-one-in">{formatChancePercent(chance.percent)} of applications</strong>
                )}{' '}
                can be allotted a lot.
              </p>
              <p>
                When the retail category is oversubscribed, lots are allotted by lottery, so this is a ratio and not a
                result for any single application.
              </p>
            </>
          ) : (
            <p>
              The retail category was subscribed <strong>{multiple} times</strong>, at or below the shares on offer. A
              lottery is then normally not needed on subscription alone.
            </p>
          )}
          <p className="text-xs text-gray-500">
            Worked out from the latest subscription figure recorded after bidding closed ({asAt}); the last figure the exchange
            publishes can differ slightly. It is not a forecast and not investment advice. The basis of allotment published by the registrar and the exchange is the record.
          </p>
        </CardContent>
      </Card>
    </section>
  );
}
