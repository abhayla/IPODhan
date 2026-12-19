import Link from 'next/link';
import { getGuide } from '@/lib/guides/guides-registry';

const MAINBOARD_SLUGS = ['how-ipo-allotment-works', 'how-to-apply-for-ipo-using-upi', 'ipo-categories-qib-nii-retail'];
const SME_SLUGS = ['how-ipo-allotment-works', 'how-to-apply-for-ipo-using-upi', 'sme-ipo-rules-explained'];

/** Links to our own guides; titles come from the guide registry, so a renamed guide updates here. */
export function LearnTheBasics({ isSme }: { isSme: boolean }) {
  const guides = (isSme ? SME_SLUGS : MAINBOARD_SLUGS)
    .map((slug) => getGuide(slug))
    .filter((g): g is NonNullable<typeof g> => Boolean(g));
  if (guides.length === 0) return null;

  return (
    <section id="learn" className="rounded-lg border bg-card p-4 sm:p-6" aria-labelledby="learn-heading">
      <h2 id="learn-heading" className="mb-3 text-lg font-semibold">Learn the basics</h2>
      <ul className="grid gap-3 sm:grid-cols-3">
        {guides.map((g) => (
          <li key={g.slug}>
            <Link
              href={`/guides/${g.slug}`}
              className="flex min-h-[44px] flex-col justify-center rounded-lg bg-muted/50 px-3 py-2 hover:bg-muted"
            >
              <span className="text-xs text-muted-foreground">Guide</span>
              <span className="text-sm font-semibold">{g.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
