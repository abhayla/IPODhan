/**
 * IPO Score Utilities (Story 4.7)
 * Helper functions for score colors, ranges, and display
 *
 * OD-125 (#167): getScoreBgClass/TextClass/BorderClass, getScoreCategory and
 * formatScore render the badge total on the SAME 0-10 scale
 * `/api/ipos/[slug]/score` and IPOScoreSection use (see
 * lib/adapters/ipo-score-display-adapter.ts) — a stored `ipo_scores` row
 * (0-100 raw) must be converted via `adaptStoredScore(...).totalScore`
 * before it reaches these functions. ScoreRange and parseScoreRange are on the
 * same 0-10 scale.
 */

import type { ConfidenceLevel } from '@/lib/db/types';

/**
 * Score range types for filtering
 */
export type ScoreRange = '0-2.4' | '2.5-4.9' | '5-7.4' | '7.5-10' | 'all';

/** Ranges from links shared while the filter was on 0-100. */
const LEGACY_RANGES: Record<string, ScoreRange> = {
  '0-25': '0-2.4',
  '26-50': '2.5-4.9',
  '51-75': '5-7.4',
  '76-100': '7.5-10',
};

/** The 0-10 bounds a `scoreRange` parameter asks for, or null when it asks for no filter. */
export function parseScoreRange(raw: string | null | undefined): [number, number] | null {
  const match = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(LEGACY_RANGES[raw ?? ''] ?? raw ?? '');
  if (!match) return null;
  const min = Number(match[1]);
  const max = Number(match[2]);
  return min <= max && max <= 10 ? [min, max] : null;
}

/**
 * Score color scheme based on total score (0-10 scale — see file header)
 * 0-2.5: red, 2.6-5: orange, 5.1-7.5: yellow, 7.6-10: green
 */
export function getScoreColor(score: number): string {
  if (score <= 2.5) return 'red';
  if (score <= 5) return 'orange';
  if (score <= 7.5) return 'yellow';
  return 'green';
}

/**
 * Get Tailwind CSS classes for score badge background (0-10 scale)
 */
export function getScoreBgClass(score: number): string {
  if (score >= 7.6) return 'bg-green-100 dark:bg-green-900/20';
  if (score >= 5.1) return 'bg-yellow-100 dark:bg-yellow-900/20';
  if (score >= 2.6) return 'bg-orange-100 dark:bg-orange-900/20';
  return 'bg-red-100 dark:bg-red-900/20';
}

/**
 * Get Tailwind CSS classes for score badge text (0-10 scale)
 */
export function getScoreTextClass(score: number): string {
  if (score >= 7.6) return 'text-green-700 dark:text-green-300';
  if (score >= 5.1) return 'text-yellow-700 dark:text-yellow-300';
  if (score >= 2.6) return 'text-orange-700 dark:text-orange-300';
  return 'text-red-700 dark:text-red-300';
}

/**
 * Get Tailwind CSS classes for score badge border (0-10 scale)
 */
export function getScoreBorderClass(score: number): string {
  if (score >= 7.6) return 'border-green-300 dark:border-green-700';
  if (score >= 5.1) return 'border-yellow-300 dark:border-yellow-700';
  if (score >= 2.6) return 'border-orange-300 dark:border-orange-700';
  return 'border-red-300 dark:border-red-700';
}

/**
 * Get confidence level display text
 */
export function getConfidenceText(confidence: ConfidenceLevel): string {
  // Title-case for display (the badge is the only consumer). The raw enum is
  // HIGH/MEDIUM/LOW; render it as High/Medium/Low for a polished badge.
  const labels: Record<ConfidenceLevel, string> = {
    HIGH: 'High',
    MEDIUM: 'Medium',
    LOW: 'Low',
  };
  return labels[confidence] ?? confidence;
}

/**
 * Get confidence level icon
 */
export function getConfidenceIcon(confidence: ConfidenceLevel): string {
  switch (confidence) {
    case 'HIGH':
      return '⚡'; // Lightning bolt for high confidence
    case 'MEDIUM':
      return '○'; // Circle for medium confidence
    case 'LOW':
      return '◐'; // Half-filled circle for low confidence
  }
}

/**
 * Get confidence level Tailwind CSS classes
 */
export function getConfidenceClass(confidence: ConfidenceLevel): string {
  switch (confidence) {
    case 'HIGH':
      return 'text-green-600 dark:text-green-400';
    case 'MEDIUM':
      return 'text-yellow-600 dark:text-yellow-400';
    case 'LOW':
      return 'text-gray-600 dark:text-gray-400';
  }
}

/**
 * Check if score falls within a range
 */
export function isScoreInRange(score: number, range: ScoreRange): boolean {
  const bounds = parseScoreRange(range);
  return !bounds || (score >= bounds[0] && score <= bounds[1]);
}

/**
 * Get score range label for display
 */
export function getScoreRangeLabel(range: ScoreRange): string {
  if (range === 'all') return 'All Scores';
  return range;
}

/**
 * Format score for display on the API's 0-10 scale (adds /10)
 */
export function formatScore(score: number): string {
  return `${score}/10`;
}

/**
 * Format component score for display (adds /25)
 */
export function formatComponentScore(score: number): string {
  return `${score}/25`;
}

/**
 * Calculate score percentage
 */
export function getScorePercentage(score: number, maxScore: number = 100): number {
  return Math.round((score / maxScore) * 100);
}
