/**
 * Zerodha Authorised Person disclosure, required verbatim (SEBI Feb 2026 social
 * media disclosure circular + Zerodha principal-Member instructions). Shown in the
 * site footer on every page (owner decision, 14 Dec 2026), not beside each button.
 */
export function ZerodhaApDisclosure({ align = 'center' }: { align?: 'center' | 'left' }) {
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
