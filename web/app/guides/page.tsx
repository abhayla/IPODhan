import { Metadata } from 'next';
import Link from 'next/link';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { GUIDES } from '@/lib/guides/guides-registry';

export const metadata: Metadata = {
  title: 'IPO Guides for Indian Investors',
  description: 'Plain-language guides on applying for an IPO, ASBA, allotment, lot size, SME rules and more, with sources from SEBI, NSE and BSE.',
  alternates: { canonical: '/guides' },
};

export default function GuidesIndexPage() {
  return (
    <div className="min-h-screen bg-background">
      <div className="border-b bg-muted/30">
        <div className="container mx-auto px-4 py-3">
          <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Guides' }]} />
        </div>
      </div>
      <div className="container mx-auto px-4 py-8">
        <h1 className="text-3xl font-bold text-foreground mb-2">IPO guides</h1>
        <p className="text-muted-foreground mb-8">
          How the IPO process works, in plain words, with the SEBI, NSE and BSE documents each fact comes from. General
          education, not investment advice.
        </p>
        <ul className="grid gap-4 sm:grid-cols-2">
          {GUIDES.map((guide) => (
            <li key={guide.slug}>
              <Link
                href={`/guides/${guide.slug}`}
                className="block min-h-[44px] rounded-lg border p-5 transition-colors hover:border-primary hover:bg-muted/40"
              >
                <h2 className="text-lg font-semibold text-foreground mb-1">{guide.title}</h2>
                <p className="text-sm text-muted-foreground">{guide.description}</p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
