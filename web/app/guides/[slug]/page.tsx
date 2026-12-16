import { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Breadcrumbs } from '@/components/layout/Breadcrumbs';
import { GUIDES, getGuide } from '@/lib/guides/guides-registry';
import { guideArticleSchema, guideHowToSchema } from '@/lib/guides/guide-schema';
import { generateBreadcrumbSchema, toJsonLdScript } from '@/lib/seo/structured-data';

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || 'https://ipodhan.com';

interface PageProps {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return GUIDES.map((g) => ({ slug: g.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const guide = getGuide((await params).slug);
  if (!guide) return {};
  return {
    title: guide.title,
    description: guide.description,
    alternates: { canonical: `/guides/${guide.slug}` },
  };
}

export default async function GuidePage({ params }: PageProps) {
  const guide = getGuide((await params).slug);
  if (!guide) notFound();

  const schemas = [
    guideArticleSchema(guide),
    guideHowToSchema(guide),
    generateBreadcrumbSchema([
      { name: 'Home', url: `${BASE_URL}/` },
      { name: 'Guides', url: `${BASE_URL}/guides` },
      { name: guide.title, url: `${BASE_URL}/guides/${guide.slug}` },
    ]),
  ].filter((s): s is object => s !== null);

  const reviewed = new Date(`${guide.reviewed}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div className="min-h-screen bg-background">
      {schemas.map((schema, i) => (
        <script
          key={i}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: toJsonLdScript(schema) }}
        />
      ))}
      <div className="border-b bg-muted/30">
        <div className="container mx-auto px-4 py-3">
          <Breadcrumbs
            items={[{ label: 'Home', href: '/' }, { label: 'Guides', href: '/guides' }, { label: guide.title }]}
          />
        </div>
      </div>
      <article className="container mx-auto max-w-3xl px-4 py-8">
        <h1 className="text-3xl font-bold text-foreground mb-2">{guide.title}</h1>
        <p className="text-xs text-muted-foreground mb-6">Facts last reviewed {reviewed}</p>
        <p className="text-base text-foreground mb-6">{guide.intro}</p>

        {guide.steps && (
          <section className="mb-8" aria-labelledby="steps-heading">
            <h2 id="steps-heading" className="text-xl font-semibold mb-3">
              Steps
            </h2>
            <ol className="list-decimal space-y-3 pl-5">
              {guide.steps.map((step) => (
                <li key={step.name}>
                  <strong>{step.name}.</strong> {step.text}
                </li>
              ))}
            </ol>
          </section>
        )}

        {guide.sections.map((section) => (
          <section key={section.heading} className="mb-6">
            <h2 className="text-xl font-semibold mb-2">{section.heading}</h2>
            {section.paragraphs.map((p) => (
              <p key={p} className="mb-2 text-foreground">
                {p}
              </p>
            ))}
            {section.bullets && (
              <ul className="list-disc space-y-1 pl-5 text-foreground">
                {section.bullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <section className="mb-6" aria-labelledby="sources-heading">
          <h2 id="sources-heading" className="text-xl font-semibold mb-2">
            Sources
          </h2>
          <ul className="list-disc pl-5 text-sm break-words">
            {guide.sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center text-primary underline">
                  {s.label}
                </a>
              </li>
            ))}
          </ul>
        </section>

        <nav aria-label="Related" className="border-t pt-4">
          <h2 className="text-base font-semibold mb-2">Related</h2>
          <ul className="flex flex-wrap gap-2">
            {guide.related.map((r) => (
              <li key={r.href}>
                <Link
                  href={r.href}
                  className="inline-flex min-h-[44px] items-center rounded-md border px-3 text-sm hover:border-primary"
                >
                  {r.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </article>
    </div>
  );
}
