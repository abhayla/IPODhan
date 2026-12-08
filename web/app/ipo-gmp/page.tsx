import Link from 'next/link';
import { ShieldCheck, BarChart3, ExternalLink } from 'lucide-react';
import { generateExplainerMetadata } from '@/lib/seo/metadata';

// OD-172: the one page on the site that names grey market premium, to say why the
// site no longer shows it. It carries no figure. It is reachable from the sitemap
// and search, and deliberately not linked from the navigation or footer.

export const metadata = generateExplainerMetadata({
  path: '/ipo-gmp',
  title: 'Why IPO Dhan does not show IPO GMP (grey market premium)',
  description:
    'SEBI has advised market participants not to publish grey market premium (GMP) for upcoming IPOs. Here is why IPO Dhan shows no GMP, and what to look at instead.',
});

const OFFICIAL_SOURCES = [
  { name: 'NSE', href: 'https://www.nseindia.com', note: 'Live bids and subscription for NSE issues' },
  { name: 'BSE', href: 'https://www.bseindia.com', note: 'Live bids and subscription for BSE issues' },
  { name: 'SEBI', href: 'https://www.sebi.gov.in', note: 'Press releases and investor advisories' },
] as const;

export default function IpoGmpExplainerPage() {
  return (
    <main className="container mx-auto max-w-3xl px-4 py-12">
      <h1 className="mb-6 text-3xl font-bold text-gray-900 dark:text-gray-100 md:text-4xl">
        Why we do not show IPO GMP
      </h1>

      <section className="mb-8 space-y-4 text-gray-700 dark:text-gray-300">
        <p>
          Grey market premium (GMP) is the price at which IPO shares are said to change hands
          informally before they list. It is not traded on any exchange, nobody verifies it, and
          no regulator oversees it.
        </p>
        <p>
          On 23 November 2026 SEBI issued an advisory (press release No. 76/2026) asking
          registered intermediaries and market participants not to publish or circulate GMP
          figures for upcoming IPOs, and telling investors not to treat GMP as a guide to the
          listing price or to returns.
        </p>
        <p>
          IPO Dhan follows that advisory. We no longer show GMP anywhere on the site, and our IPO
          score does not use it.
        </p>
      </section>

      <section className="mb-8 rounded-lg border border-gray-200 p-6 dark:border-gray-800">
        <h2 className="mb-4 flex items-center gap-2 text-xl font-semibold text-gray-900 dark:text-gray-100">
          <BarChart3 className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          What to look at instead
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-gray-700 dark:text-gray-300">
          <li>
            <strong>Official subscription figures</strong>: how many times each investor category
            has bid, published by the exchanges while the issue is open. We show them on every
            IPO page, on the <Link href="/mainboard-ipos" className="text-blue-600 underline dark:text-blue-400">mainboard IPO list</Link>{' '}
            and on the <Link href="/sme-ipos" className="text-blue-600 underline dark:text-blue-400">SME IPO list</Link>.
          </li>
          <li>
            <strong>The offer document</strong>: the company&apos;s financials, the objects of the
            issue and the risk factors, linked from each IPO page.
          </li>
          <li>
            <strong>Valuation against listed peers</strong>: the price-to-earnings and other
            ratios on each IPO page.
          </li>
        </ul>
      </section>

      <section className="mb-8">
        <h2 className="mb-4 flex items-center gap-2 text-xl font-semibold text-gray-900 dark:text-gray-100">
          <ShieldCheck className="h-5 w-5 text-green-600 dark:text-green-400" aria-hidden="true" />
          Official sources
        </h2>
        <ul className="space-y-3">
          {OFFICIAL_SOURCES.map((source) => (
            <li key={source.name}>
              <a
                href={source.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-blue-600 underline dark:text-blue-400"
              >
                {source.name}
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
              <span className="text-gray-600 dark:text-gray-400"> — {source.note}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
