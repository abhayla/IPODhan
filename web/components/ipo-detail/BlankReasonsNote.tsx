import { groupBlankReasons, type BlankReasons } from '@/lib/ipo-detail/blank-reason';
import { SHOWN_IN_PLACE } from '@/lib/ipo-detail/blank-label';

/**
 * OD-312: one short note naming everything this page does not show and why, so no section needs an
 * empty box of its own.
 */
export function BlankReasonsNote({ reasons }: { reasons: BlankReasons }) {
  const groups = groupBlankReasons(reasons, SHOWN_IN_PLACE);
  if (groups.length === 0) return null;
  return (
    <section id="not-shown" className="ds-card scroll-mt-28" aria-labelledby="not-shown-h" data-testid="blank-reasons">
      <h2 id="not-shown-h" className="ds-card-title">Not shown on this page</h2>
      <dl className="space-y-2.5">
        {groups.map((g) => (
          <div key={g.reason} data-reason={g.reason}>
            <dt className="text-[13px] font-semibold">{g.text}</dt>
            <dd className="text-[13px] text-muted-foreground break-words">{g.labels.join(', ')}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
