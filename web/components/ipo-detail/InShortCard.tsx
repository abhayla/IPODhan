import { buildInShort, type InShortInput } from '@/lib/ipo-detail/in-short';

export function InShortCard({ input }: { input: InShortInput }) {
  return (
    <section id="summary" className="ds-card scroll-mt-28" aria-labelledby="in-short-h">
      <h2 id="in-short-h" className="ds-card-title">Summary</h2>
      <p>{buildInShort(input)}</p>
      <p className="mt-2 text-[11px] leading-snug text-muted-foreground">Written from the fields on this page, so it changes when the data changes.</p>
    </section>
  );
}
