'use client';

import dynamic from 'next/dynamic';
import { MountWhenNear } from '@/components/ui/mount-when-near';
import type { BreakdownSlice } from './IssueBreakdownPie';

// ssr:false keeps recharts out of the page's first JavaScript; the fixed-height box stops the
// layout from jumping when the pie arrives. The amounts are text in IssueBreakdownChart.
const IssueBreakdownPie = dynamic(() => import('./IssueBreakdownPie'), {
  ssr: false,
  loading: () => <div className="h-[300px]" aria-hidden="true" />,
});

export function IssueBreakdownPieLazy({ data }: { data: BreakdownSlice[] }) {
  return (
    <MountWhenNear height={300}>
      <IssueBreakdownPie data={data} />
    </MountWhenNear>
  );
}
