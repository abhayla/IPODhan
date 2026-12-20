import type { ReactNode } from 'react';
import { LearnTheBasics } from '@/components/ipo-detail/LearnTheBasics';

function Fold({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return (
    <details id={id} className="group scroll-mt-28 border-b border-border last:border-b-0">
      <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 py-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden="true" className="text-lg text-muted-foreground group-open:hidden">+</span>
        <span aria-hidden="true" className="hidden text-lg text-muted-foreground group-open:inline">–</span>
      </summary>
      <div className="space-y-5 pb-4">{children}</div>
    </details>
  );
}

/** Block 19: the reference tail of the page, every part collapsed. A part with no content is left out. */
export function MoreOnThisPage({ isSme, risks, reference }: { isSme: boolean; risks: ReactNode; reference: ReactNode }) {
  return (
    <section id="more" className="ds-card scroll-mt-28" aria-labelledby="more-h">
      <h2 id="more-h" className="ds-card-title">More on this page</h2>
      {risks && <Fold title="Risk factors (top 5)" id="risks">{risks}</Fold>}
      <Fold title="Listing facts and documents" id="reference">{reference}</Fold>
      <Fold title="Learn the basics" id="learn"><LearnTheBasics isSme={isSme} /></Fold>
    </section>
  );
}
