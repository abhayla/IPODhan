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
      <div className="divide-y">
        {items.map((item) => (
          <details key={item.question} className="group">
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
              {item.question}
              <span aria-hidden="true" className="text-lg text-muted-foreground group-open:hidden">+</span>
              <span aria-hidden="true" className="hidden text-lg text-muted-foreground group-open:inline">–</span>
            </summary>
            <p className="pb-3 text-sm text-muted-foreground">{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
