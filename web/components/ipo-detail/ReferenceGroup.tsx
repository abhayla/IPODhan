'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * Reference blocks (lead manager, company contact, documents) behind one
 * disclosure: closed on a phone so the page is shorter, open from tablet width.
 * The content is in the server HTML either way.
 */
export function ReferenceGroup({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (window.matchMedia('(min-width: 768px)').matches && ref.current) ref.current.open = true;
  }, []);

  return (
    <section id="reference" className="scroll-mt-28 rounded-lg border bg-card">
      <details ref={ref} className="group">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 text-lg font-semibold sm:px-6 [&::-webkit-details-marker]:hidden">
          Reference
          <span className="text-sm font-normal text-muted-foreground">
            <span className="group-open:hidden">Show</span>
            <span className="hidden group-open:inline">Hide</span>
          </span>
        </summary>
        <div className="space-y-5 px-4 pb-4 sm:px-6 sm:pb-6">{children}</div>
      </details>
    </section>
  );
}
