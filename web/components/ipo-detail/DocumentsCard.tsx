import type { ComponentProps } from 'react';
import { DocumentList } from '@/components/ipo/DocumentList';

/** A page that shows no document says so, instead of dropping the section without a reason. */
export function DocumentsCard({ documents }: { documents: ComponentProps<typeof DocumentList>['documents'] | null | undefined }) {
  return (
    <section id="documents" className="scroll-mt-28">
      <div className="ds-card">
        <h3 className="ds-card-title">Documents</h3>
        {documents?.length ? (
          <DocumentList documents={documents} />
        ) : (
          <p className="text-sm text-muted-foreground">Official offer document link awaited.</p>
        )}
      </div>
    </section>
  );
}
