import React from 'react';

/** D61: the company's own words, verbatim, always labelled as theirs. */
export function CompanyStrengths({ strengths }: { strengths: readonly string[] }) {
  if (strengths.length === 0) return null;
  return (
    <section id="strengths" className="ds-card scroll-mt-28">
      <h2 className="ds-card-title">Company strengths</h2>
      <p className="mb-2 text-xs text-muted-foreground">As stated by the company in the offer document.</p>
      <ul className="list-disc space-y-1.5 pl-5 text-sm break-words">
        {strengths.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </section>
  );
}
