/**
 * PeerComparisonSection Component
 * Displays peer company financial comparison for IPO detail page
 * Shows PE Ratio, EPS, RONW, NAV, and PBV Ratio metrics
 */

'use client';

import { blockSources } from '@/lib/services/provenance-field-groups';
import { AlertCircle, TrendingUp, Building2 } from 'lucide-react';
import type { PeerCompany } from '@/lib/db/types';

interface PeerComparisonSectionProps {
  peerCompanies: PeerCompany[];
  companyName?: string;
}

/**
 * Format number with commas for readability
 */
function formatNumber(num: number | string | null): string {
  if (num === null || num === undefined) return 'N/A';
  const numValue = typeof num === 'string' ? parseFloat(num) : num;
  if (isNaN(numValue)) return 'N/A';
  return numValue.toLocaleString('en-IN', { maximumFractionDigits: 2 });
}

/**
 * Format percentage with % suffix
 */
function formatPercent(num: number | string | null): string {
  if (num === null || num === undefined) return 'N/A';
  const numValue = typeof num === 'string' ? parseFloat(num) : num;
  if (isNaN(numValue)) return 'N/A';
  return `${numValue.toFixed(2)}%`;
}

/**
 * Main Peer Comparison Section
 */
export function PeerComparisonSection({ peerCompanies, companyName }: PeerComparisonSectionProps) {
  // If no peer companies, show "No Peers Available" state
  if (!peerCompanies || peerCompanies.length === 0) {
    return (
      <div className="ds-card border-dashed border-muted-foreground/30">
        <div className="flex flex-col items-center justify-center gap-3 text-center">
          <AlertCircle className="h-6 w-6 text-muted-foreground/50" />
          <div>
            <h3 className="ds-card-title !mb-1 justify-center">No Peer Data Available</h3>
            <p className="text-xs text-muted-foreground">
              Peer comparison data is not yet available for this IPO.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const peerSources = blockSources(
    Object.fromEntries(
      peerCompanies.map((p) => [p.id, { chosenSource: p.dataSource ?? null, chosenDocumentType: p.sourceDocumentType ?? null, confirmedAt: null }])
    ),
    peerCompanies.map((p) => p.id)
  );

  return (
    <div className="ds-card space-y-3">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <Building2 className="h-4 w-4 text-primary" />
          <h3 className="ds-card-title !mb-0">Listed peers</h3>
        </div>
        <p className="text-xs text-muted-foreground">
          Compare {companyName || 'this IPO'} with industry peers based on financial metrics
        </p>
      </div>

      {/* Desktop Table View */}
      <div className="hidden lg:block overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b">
              <th className="text-left px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">Company</th>
              <th className="text-right px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">PE Ratio</th>
              <th className="text-right px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">EPS (₹)</th>
              <th className="text-right px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">RONW (%)</th>
              <th className="text-right px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">NAV (₹)</th>
              <th className="text-right px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">PBV Ratio</th>
              <th className="text-center px-1.5 py-[7px] text-[11px] font-semibold text-muted-foreground">Listed</th>
            </tr>
          </thead>
          <tbody>
            {peerCompanies.map((peer, index) => (
              <tr
                key={peer.id}
                className={`border-b last:border-b-0 hover:bg-muted/30 transition-colors ${
                  index % 2 === 0 ? 'bg-muted/10' : ''
                }`}
              >
                <td className="px-1.5 py-[7px]">
                  <div className="flex flex-col">
                    <span className="font-medium text-foreground">{peer.companyName}{peerSources.marks[peer.id] ? ` ${peerSources.marks[peer.id]}` : ''}</span>
                    {peer.sector && (
                      <span className="text-xs text-muted-foreground">{peer.sector}</span>
                    )}
                  </div>
                </td>
                <td className="text-right px-1.5 py-[7px] text-[13px] text-muted-foreground">
                  {formatNumber(peer.peRatio)}
                </td>
                <td className="text-right px-1.5 py-[7px] text-[13px] text-muted-foreground">
                  ₹{formatNumber(peer.eps)}
                </td>
                <td className="text-right px-1.5 py-[7px] text-[13px] text-muted-foreground">
                  {formatPercent(peer.ronw)}
                </td>
                <td className="text-right px-1.5 py-[7px] text-[13px] text-muted-foreground">
                  ₹{formatNumber(peer.nav)}
                </td>
                <td className="text-right px-1.5 py-[7px] text-[13px] text-muted-foreground">
                  {formatNumber(peer.pbvRatio)}
                </td>
                <td className="text-center px-1.5 py-[7px]">
                  {peer.isListed ? (
                    <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400">
                      Yes
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-400">
                      No
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Mobile Card View */}
      <div className="lg:hidden space-y-4">
        {peerCompanies.map((peer) => (
          <div key={peer.id} className="rounded-lg border bg-muted/10 p-4 space-y-3">
            <div className="flex items-start justify-between">
              <div>
                <h4 className="font-semibold text-foreground">{peer.companyName}{peerSources.marks[peer.id] ? ` ${peerSources.marks[peer.id]}` : ''}</h4>
                {peer.sector && (
                  <p className="text-xs text-muted-foreground mt-1">{peer.sector}</p>
                )}
              </div>
              {peer.isListed && (
                <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400">
                  Listed
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 text-[13px]">
              <div>
                <span className="text-muted-foreground">PE Ratio</span>
                <p className="font-medium text-foreground mt-0.5">{formatNumber(peer.peRatio)}</p>
              </div>
              <div>
                <span className="text-muted-foreground">EPS</span>
                <p className="font-medium text-foreground mt-0.5">₹{formatNumber(peer.eps)}</p>
              </div>
              <div>
                <span className="text-muted-foreground">RONW</span>
                <p className="font-medium text-foreground mt-0.5">{formatPercent(peer.ronw)}</p>
              </div>
              <div>
                <span className="text-muted-foreground">NAV</span>
                <p className="font-medium text-foreground mt-0.5">₹{formatNumber(peer.nav)}</p>
              </div>
              <div>
                <span className="text-muted-foreground">PBV Ratio</span>
                <p className="font-medium text-foreground mt-0.5">{formatNumber(peer.pbvRatio)}</p>
              </div>
            </div>
            {/* Per-card 'Financial Type' + 'Source:' footer removed — repetitive
                chrome that broke the quiet-grid feel; source noted once below the
                section instead (R33 #1). */}
          </div>
        ))}
      </div>

      {/* Legend */}
      <div className="pt-4 border-t">
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-1">
            <TrendingUp className="h-3 w-3" />
            <span><strong>PE Ratio:</strong> Price-to-Earnings Ratio</span>
          </div>
          <div>
            <strong>EPS:</strong> Earnings Per Share
          </div>
          <div>
            <strong>RONW:</strong> Return on Net Worth
          </div>
          <div>
            <strong>NAV:</strong> Net Asset Value
          </div>
          <div>
            <strong>PBV:</strong> Price-to-Book Value Ratio
          </div>
        </div>
      </div>

      {/* Data Note */}
      {peerCompanies.length > 0 && peerCompanies[0].lastUpdated && (
        <div className="pt-2 text-xs text-muted-foreground">
          {peerSources.line ? `${peerSources.line}. ` : ''}Last updated: {new Date(peerCompanies[0].lastUpdated).toLocaleDateString('en-IN', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            timeZone: 'Asia/Kolkata',
          })}
        </div>
      )}
    </div>
  );
}
