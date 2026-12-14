/**
 * IssueBreakdownChart Component (Story 4.11)
 *
 * Displays a pie chart visualization of Fresh Issue vs OFS breakdown
 * with tooltips and percentages.
 */

import React from 'react';
import { IssueBreakdownPieLazy } from './IssueBreakdownPieLazy';

interface IssueBreakdownChartProps {
  freshIssue: string | number | null | undefined;
  ofsIssue: string | number | null | undefined;
  className?: string;
}

const COLORS = {
  freshIssue: '#3B82F6', // Blue
  ofsIssue: '#10B981', // Green
};

export function IssueBreakdownChart({
  freshIssue,
  ofsIssue,
  className = '',
}: IssueBreakdownChartProps) {
  // fresh_issue / ofs_issue are stored in RUPEES (same convention as issue_size,
  // which they sum to). Convert to crore for display so this matches the
  // formatIssueSizeCrores SSOT used everywhere else (#8 sibling — unit consistency).
  const RUPEES_PER_CRORE = 10000000;
  const freshValue = (freshIssue ? parseFloat(freshIssue.toString()) : 0) / RUPEES_PER_CRORE;
  const ofsValue = (ofsIssue ? parseFloat(ofsIssue.toString()) : 0) / RUPEES_PER_CRORE;
  const totalValue = freshValue + ofsValue;

  // If no data available
  if (totalValue === 0) {
    return (
      <div
        className={`flex items-center justify-center h-64 bg-gray-50 rounded-lg ${className}`}
      >
        <p className="text-gray-500 text-sm">No issue breakdown data available</p>
      </div>
    );
  }

  // Prepare chart data
  const data = [
    {
      name: 'Fresh Issue',
      value: freshValue,
      percentage: ((freshValue / totalValue) * 100).toFixed(1),
    },
    {
      name: 'Offer for Sale (OFS)',
      value: ofsValue,
      percentage: ((ofsValue / totalValue) * 100).toFixed(1),
    },
  ].filter((item) => item.value > 0); // Only show non-zero values

  return (
    <div className={className}>
      <IssueBreakdownPieLazy data={data} />

      {/* Breakdown summary */}
      <div className="mt-4 space-y-2">
        {freshValue > 0 && (
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-2">
              <div
                className="w-3 h-3 rounded-full"
                style={{ backgroundColor: COLORS.freshIssue }}
              />
              <span className="text-sm text-gray-700">Fresh Issue</span>
            </div>
            <span className="text-sm font-semibold text-gray-900">
              ₹{freshValue.toFixed(2)} Cr
            </span>
          </div>
        )}
        {ofsValue > 0 && (
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-2">
              <div
                className="w-3 h-3 rounded-full"
                style={{ backgroundColor: COLORS.ofsIssue }}
              />
              <span className="text-sm text-gray-700">Offer for Sale (OFS)</span>
            </div>
            <span className="text-sm font-semibold text-gray-900">
              ₹{ofsValue.toFixed(2)} Cr
            </span>
          </div>
        )}
        <div className="pt-2 border-t border-gray-200 flex justify-between items-center">
          <span className="text-sm font-semibold text-gray-900">Total Issue Size</span>
          <span className="text-sm font-bold text-gray-900">
            ₹{totalValue.toFixed(2)} Cr
          </span>
        </div>
      </div>
    </div>
  );
}
