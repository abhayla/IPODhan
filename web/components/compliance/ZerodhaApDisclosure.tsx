/**
 * Zerodha Authorised Person disclosure, required verbatim wherever a Zerodha
 * partner link is shown to a reader (SEBI Feb 2026 social media disclosure
 * circular + Zerodha principal-Member instructions).
 *
 * `compact` is the line shown beside each referral button: the same verbatim
 * words in one tight paragraph at 11px (NSE Code of Advertisement §4.2 needs
 * the warning verbatim and at least 10px). The footer carries the `full` block.
 */
export function ZerodhaApDisclosure({
  align = 'center',
  variant = 'full',
}: {
  align?: 'center' | 'left';
  variant?: 'full' | 'compact';
}) {
  if (variant === 'compact') {
    return (
      <p
        data-testid="zerodha-ap-disclosure"
        className="text-left text-[11px] leading-snug text-gray-600 dark:text-gray-400"
      >
        Zerodha Broking Ltd.: SEBI Registration no.: INZ000031633 | Passive Income Financial
        Solutions Private Limited | NSE AP reg. no.: AP2516003693. Investments in securities
        market are subject to market risks, read all the related documents carefully before
        investing.
      </p>
    );
  }
  return (
    <div
      data-testid="zerodha-ap-disclosure"
      className={`text-xs text-gray-600 dark:text-gray-400 space-y-1 ${
        align === 'center' ? 'mx-auto max-w-3xl px-4 text-center' : 'text-left'
      }`}
    >
      <p>
        Zerodha Broking Ltd.: SEBI Registration no.: INZ000031633 | Passive Income
        Financial Solutions Private Limited | NSE AP reg. no.: AP2516003693
      </p>
      <p>
        Investments in securities market are subject to market risks, read all the
        related documents carefully before investing.
      </p>
    </div>
  );
}
