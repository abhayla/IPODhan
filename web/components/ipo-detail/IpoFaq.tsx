import { buildIpoFaq, generateFaqPageSchema, type IpoFaqInput } from '@/lib/seo/ipo-faq';
import { toJsonLdScript } from '@/lib/seo/structured-data';

/** Server-rendered FAQ: every answer is visible text (required for FAQPage markup). */
export function IpoFaq({ ipo }: { ipo: IpoFaqInput }) {
  const items = buildIpoFaq(ipo);
  if (items.length === 0) return null;

  return (
    <section id="faq" className="scroll-mt-28 rounded-lg border bg-card p-4 sm:p-6" aria-labelledby="faq-heading">
      <script
        id="faq-schema"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: toJsonLdScript(generateFaqPageSchema(items)) }}
      />
      <h2 id="faq-heading" className="mb-3 text-lg font-semibold">
        {ipo.companyName} IPO: frequently asked questions
      </h2>
      <dl className="divide-y">
        {items.map((item) => (
          <div key={item.question} className="py-3">
            <dt className="text-sm font-medium">{item.question}</dt>
            <dd className="mt-1 text-sm text-muted-foreground">{item.answer}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
