'use client';

/**
 * FinancialRatiosGrid Component
 *
 * Cards for the finance figures no other block on the page prints.
 */

import React from 'react';
import type { FinancialRatiosGridProps } from './types';

export function FinancialRatiosGrid({
  ratios,
}: FinancialRatiosGridProps): React.ReactElement {
  return (
    <div className="space-y-4">
      <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
        More financial figures
      </h3>

      {/* Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 gap-4">
        {ratios.map((ratio) => (
          <div
            key={ratio.label}
            className={`
              border-l-4 rounded-lg p-4 transition-shadow hover:shadow-md
              border-l-gray-500 bg-gray-50 dark:bg-gray-950/20
            `}
          >
            {/* Header */}
            <div className="flex items-start justify-between mb-2">
              <div>
                <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300">
                  {ratio.label}
                </h4>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {ratio.description}
                </p>
              </div>
            </div>

            {/* Value */}
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-gray-900 dark:text-gray-100">
                {ratio.value}
              </span>
              {ratio.trendPercentage !== null && (
                <span
                  className={`text-xs font-medium ${
                    ratio.trendPercentage >= 0
                      ? 'text-green-600 dark:text-green-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {ratio.trendPercentage >= 0 ? '+' : ''}
                  {ratio.trendPercentage.toFixed(1)}%
                </span>
              )}
            </div>

          </div>
        ))}
      </div>

    </div>
  );
}

/**
 * Export display name for debugging
 */
FinancialRatiosGrid.displayName = 'FinancialRatiosGrid';
