import { buildInShort, type InShortInput } from '@/lib/ipo-detail/in-short';

export function InShortCard({ input }: { input: InShortInput }) {
  return (
    <section id="in-short" className="rounded-lg border bg-card p-4 md:p-6" aria-labelledby="in-short-h">
      <h2 id="in-short-h" className="text-lg font-semibold">In short</h2>
      <p className="mt-2 text-base leading-relaxed">{buildInShort(input)}</p>
      <p className="mt-2 text-sm text-muted-foreground">Written from the fields on this page, so it changes when the data changes.</p>
    </section>
  );
}
