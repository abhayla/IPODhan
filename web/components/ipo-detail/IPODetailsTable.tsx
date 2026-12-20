/**
 * Issue details: size, type, fresh/OFS split and face value only.
 *
 * Features:
 * - Two-column responsive layout
 * - Clean card-based design
 * - Handles null/undefined values gracefully
 *
 * @component
 */

import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FileText } from 'lucide-react';
import { formatIssueSizeCrores } from '@/lib/utils';

interface IPODetailsTableProps {
  issueSize: number | null;
  issueType: string | null;
  faceValue: number | null;
  freshIssueSize: number | null;
  offerForSaleSize: number | null;
}

/**
 * Format number with Indian numbering system
 */
function formatNumber(value: number): string {
  return value.toLocaleString('en-IN');
}

export function IPODetailsTable({
  issueSize,
  issueType,
  faceValue,
  freshIssueSize,
  offerForSaleSize,
}: IPODetailsTableProps) {
  // "None" only when the numbers prove it: an unknown OFS must not read as no OFS.
  const isAllFresh = Boolean(freshIssueSize && issueSize && Math.abs(freshIssueSize - issueSize) / issueSize < 0.005);
  // Build details array
  const details = [
    {
      label: 'Issue Size',
      value: issueSize ? formatIssueSizeCrores(issueSize) : '-',
      highlight: true
    },
    {
      label: 'Issue Type',
      value: issueType ? issueType.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : '-'
    },
    {
      label: 'Fresh Issue',
      value: freshIssueSize ? formatIssueSizeCrores(freshIssueSize) : '-'
    },
    {
      // Fresh Issue + OFS are stored in RUPEES like issue_size (they sum to it);
      // both render through the same rupees→crore SSOT so the table is unit-consistent (#8 sibling).
      label: 'Offer for Sale (OFS)',
      value: offerForSaleSize ? formatIssueSizeCrores(offerForSaleSize) : isAllFresh ? 'None' : '-'
    },
    {
      label: 'Face Value',
      value: faceValue ? `₹${formatNumber(faceValue)}` : '-'
    },
  // Price band, lot and dates live in the fact ribbon and the timetable, so
  // they are not repeated here. Rows with no value render nothing.
  ].filter((d) => d.value !== '-');

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileText className="h-5 w-5" />
          Issue details
        </CardTitle>
        <p className="text-sm text-muted-foreground mt-1">
          What is on offer
        </p>
      </CardHeader>
      <CardContent>
        {/* Plain key-value rows, 1px separators — no tinted value cells
            (spec G1: color in a key-value table = zero) */}
        <div className="grid grid-cols-1 md:grid-cols-2 md:gap-x-10">
          {details.map((detail, index) => (
            <div
              key={index}
              className="flex justify-between items-center gap-4 border-b border-border py-3"
            >
              <span className="text-sm text-muted-foreground">
                {detail.label}
              </span>
              <span className="text-sm font-semibold text-right tabular-nums">
                {detail.value}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
