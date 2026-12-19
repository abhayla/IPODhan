export function OfferDocNote({ title, id }: { title: string; id?: string }) {
  return (
    <section id={id} className="rounded-lg border border-dashed bg-muted/30 p-4 md:p-6 scroll-mt-28">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="mt-2 text-sm italic text-muted-foreground">
        From the offer document: not read into our data yet. This fills in when the document is read.
      </p>
    </section>
  );
}
