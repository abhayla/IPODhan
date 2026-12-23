#!/usr/bin/env node

/**
 * Calculate Ratings Script
 *
 * Batch script to calculate and update IPO ratings for all OPEN and CLOSED IPOs.
 * Can be run manually or scheduled to run after scraper updates.
 *
 * GMP repair (OD-172): `--gmp-repair` recomputes EVERY stored rating, any status, so a
 * rating or rationale computed while GMP was a factor is replaced. Dry run unless
 * `--apply` is also passed. Admin-overridden ratings are left alone and listed.
 *
 * Usage:
 *   npm run calculate-ratings --workspace=web
 *   npm run calculate-ratings --workspace=web -- --gmp-repair            # dry run
 *   npm run calculate-ratings --workspace=web -- --gmp-repair --apply
 *   node --loader ts-node/esm lib/scripts/calculate-ratings.ts
 *
 * @module calculate-ratings
 */

import { pathToFileURL } from 'node:url';
import { db, closePool } from '../db/index';
import { getRedisClient, closeRedisClient } from '../cache/redis-client';
import { IPORepository } from '../repositories/ipo-repository';
import { SubscriptionRepository } from '../repositories/subscription-repository';
import { FinancialDataRepository } from '../repositories/financial-data-repository';
import { calculateIPORating } from '../services/rating-service';
import { logger } from '../logger';
import type { IPO as PublicIpo } from '../db/types';
import * as schema from '@ipodhan/shared/db/schema';
import { eq, inArray, isNotNull } from 'drizzle-orm';

// A stored rationale still naming grey market premium was computed with the retired factor.
export const GMP_RATIONALE_PATTERN = /\bgmp\b|grey market/i;
import { PUBLIC_IPO_COLUMNS } from '@/lib/db/public-ipo-columns';
import { ipos } from '@ipodhan/shared/db/schema';

// The stored rationale is not a public column (OD-280); this batch script still reads it.
type IPO = PublicIpo & { ratingRationale?: string | null };
const RATING_COLUMNS = { ...PUBLIC_IPO_COLUMNS, ratingRationale: ipos.ratingRationale };

// ==================== TYPES ====================

interface RatingStats {
  processed: number;
  updated: number;
  skipped: number;
  errors: number;
  startTime: Date;
}

// ==================== SCRIPT CONFIGURATION ====================

const SCRIPT_CONFIG = {
  // Only calculate ratings for OPEN and CLOSED IPOs
  targetStatuses: ['OPEN', 'CLOSED'] as const,
  // Batch size for processing IPOs
  batchSize: 10,
  // Enable verbose logging
  verbose: process.argv.includes('--verbose') || process.argv.includes('-v'),
  // OD-172 repair: recompute every stored rating of any status
  gmpRepair: process.argv.includes('--gmp-repair'),
  // Dry run mode (don't update database). A repair is a dry run unless --apply is given.
  dryRun:
    process.argv.includes('--dry-run') ||
    (process.argv.includes('--gmp-repair') && !process.argv.includes('--apply')),
  // Specific IPO slug to process (optional)
  targetSlug: process.argv.find((arg) => arg.startsWith('--slug='))?.split('=')[1],
};

// ==================== HELPER FUNCTIONS ====================

/**
 * Log message with timestamp
 */
function log(message: string, level: 'info' | 'warn' | 'error' = 'info') {
  const timestamp = new Date().toISOString();
  const prefix = `[${timestamp}]`;

  switch (level) {
    case 'info':
      logger.info({ msg: message, script: 'calculate-ratings' });
      console.log(`${prefix} ${message}`);
      break;
    case 'warn':
      logger.warn({ msg: message, script: 'calculate-ratings' });
      console.warn(`${prefix} ⚠️  ${message}`);
      break;
    case 'error':
      logger.error({ msg: message, script: 'calculate-ratings' });
      console.error(`${prefix} ❌ ${message}`);
      break;
  }
}

/**
 * Log verbose message (only if verbose mode enabled)
 */
function logVerbose(message: string) {
  if (SCRIPT_CONFIG.verbose) {
    console.log(`  ${message}`);
  }
}

/**
 * Format duration in seconds
 */
function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;

  if (minutes > 0) {
    return `${minutes}m ${remainingSeconds}s`;
  }
  return `${seconds}s`;
}

// ==================== MAIN SCRIPT LOGIC ====================

/**
 * Calculate rating for a single IPO
 */
async function calculateRatingForIPO(
  ipo: IPO,
  repositories: {
    ipoRepo: IPORepository;
    subscriptionRepo: SubscriptionRepository;
    financialRepo: FinancialDataRepository;
  }
): Promise<{ success: boolean; updated: boolean; reason?: string }> {
  try {
    logVerbose(`Processing IPO: ${ipo.companyName} (${ipo.slug})`);

    // Check if rating override is set (skip if true)
    if (ipo.ratingOverride === true) {
      if (SCRIPT_CONFIG.gmpRepair && GMP_RATIONALE_PATTERN.test(ipo.ratingRationale ?? '')) {
        log(`  Admin-overridden rating still cites GMP, left for the admin: ${ipo.slug}`, 'warn');
      }
      logVerbose('  Skipped: Rating override is set');
      return { success: true, updated: false, reason: 'Rating override enabled' };
    }

    // Fetch all required data for rating calculation
    const [latestSubscription, financialData, peerCompanies] =
      await Promise.all([
        repositories.subscriptionRepo.findLatest(ipo.id),
        repositories.financialRepo.findByIPO(ipo.id),
        // Fetch peer companies from database
        db
          .select()
          .from(schema.peerCompanies)
          .where(eq(schema.peerCompanies.ipoId, ipo.id)),
      ]);

    logVerbose(
      `  Data: Subscription=${latestSubscription ? 'Yes' : 'No'}, ` +
        `Financials=${financialData ? 'Yes' : 'No'}, ` +
        `Peers=${peerCompanies.length}`
    );

    // Calculate rating
    const result = calculateIPORating(
      ipo,
      latestSubscription,
      peerCompanies,
      financialData
    );

    logVerbose(
      `  Rating: ${result.rating !== null ? result.rating.toFixed(1) : 'N/A'} ` +
        `(${result.availableFactors.length}/4 factors)`
    );
    logVerbose(`  Rationale: ${result.rationale}`);

    // Check if rating changed
    const ratingChanged =
      ipo.rating !== result.rating ||
      ipo.ratingRationale !== result.rationale;

    if (!ratingChanged) {
      logVerbose('  No changes to rating');
      return { success: true, updated: false, reason: 'Rating unchanged' };
    }

    // Update database (unless dry run)
    if (!SCRIPT_CONFIG.dryRun) {
      await repositories.ipoRepo.updateRating(
        ipo.id,
        result.rating,
        result.rationale
      );
      logVerbose('  ✓ Rating updated in database');
    } else {
      logVerbose('  [DRY RUN] Would update rating in database');
    }

    return { success: true, updated: true };
  } catch (error) {
    log(
      `Error calculating rating for ${ipo.companyName}: ${error instanceof Error ? error.message : String(error)}`,
      'error'
    );
    return { success: false, updated: false, reason: 'Error occurred' };
  }
}

/**
 * Main script execution
 */
async function main() {
  const stats: RatingStats = {
    processed: 0,
    updated: 0,
    skipped: 0,
    errors: 0,
    startTime: new Date(),
  };

  try {
    log('=== IPO Rating Calculation Script ===');
    log(`Mode: ${SCRIPT_CONFIG.dryRun ? 'DRY RUN' : 'LIVE'}`);
    log(`Target Statuses: ${SCRIPT_CONFIG.gmpRepair ? 'ALL with a stored rating (--gmp-repair)' : SCRIPT_CONFIG.targetStatuses.join(', ')}`);
    if (SCRIPT_CONFIG.targetSlug) {
      log(`Target Slug: ${SCRIPT_CONFIG.targetSlug}`);
    }
    log('');

    // Initialize repositories
    const redis = getRedisClient();
    const ipoRepo = new IPORepository(db, redis);
    const subscriptionRepo = new SubscriptionRepository(db, redis);
    const financialRepo = new FinancialDataRepository(db, redis);

    const repositories = { ipoRepo, subscriptionRepo, financialRepo };

    // Fetch IPOs to process
    let iposToProcess: IPO[];

    if (SCRIPT_CONFIG.targetSlug) {
      // Process specific IPO by slug
      log(`Fetching IPO with slug: ${SCRIPT_CONFIG.targetSlug}...`);
      const ipoData = await ipoRepo.findBySlug(SCRIPT_CONFIG.targetSlug);
      if (!ipoData) {
        throw new Error(`IPO not found: ${SCRIPT_CONFIG.targetSlug}`);
      }
      iposToProcess = [ipoData];
    } else if (SCRIPT_CONFIG.gmpRepair) {
      log('GMP repair: fetching every IPO with a stored rating, any status...');
      iposToProcess = await db
        .select(RATING_COLUMNS)
        .from(schema.ipos)
        .where(isNotNull(schema.ipos.rating));
      const citing = iposToProcess.filter((ipo) => GMP_RATIONALE_PATTERN.test(ipo.ratingRationale ?? ''));
      log(`Stored rationales citing GMP: ${citing.length}${citing.length ? ` (${citing.slice(0, 10).map((i) => i.slug).join(', ')}${citing.length > 10 ? ', ...' : ''})` : ''}`);
    } else {
      // Process all IPOs with target statuses
      log(`Fetching IPOs with status: ${SCRIPT_CONFIG.targetStatuses.join(', ')}...`);
      iposToProcess = await db
        .select(RATING_COLUMNS)
        .from(schema.ipos)
        .where(inArray(schema.ipos.status, [...SCRIPT_CONFIG.targetStatuses]));
    }

    log(`Found ${iposToProcess.length} IPO(s) to process`);
    log('');

    // Process IPOs
    for (let i = 0; i < iposToProcess.length; i++) {
      const ipo = iposToProcess[i];
      stats.processed++;

      log(
        `[${i + 1}/${iposToProcess.length}] Processing: ${ipo.companyName} (${ipo.slug})`
      );

      const result = await calculateRatingForIPO(ipo, repositories);

      if (!result.success) {
        stats.errors++;
      } else if (result.updated) {
        stats.updated++;
      } else {
        stats.skipped++;
      }

      // Add delay between requests to avoid overloading
      if (i < iposToProcess.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    // Print summary
    const duration = Date.now() - stats.startTime.getTime();
    log('');
    log('=== Summary ===');
    log(`Total Processed: ${stats.processed}`);
    log(`Updated: ${stats.updated}`);
    log(`Skipped (no changes): ${stats.skipped}`);
    log(`Errors: ${stats.errors}`);
    log(`Duration: ${formatDuration(duration)}`);

    if (SCRIPT_CONFIG.dryRun) {
      log('');
      log('Note: This was a DRY RUN. No changes were made to the database.');
    }
  } catch (error) {
    log(
      `Fatal error: ${error instanceof Error ? error.message : String(error)}`,
      'error'
    );
    process.exit(1);
  } finally {
    // Cleanup
    try {
      await closeRedisClient();
      await closePool();
      log('');
      log('Connections closed. Script complete.');
    } catch (error) {
      log(
        `Error during cleanup: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      );
    }
  }
}

// ==================== SCRIPT EXECUTION ====================

// Run the script if executed directly
if (require.main === module || import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('Unhandled error:', error);
    process.exit(1);
  });
}

// Export for testing
export { main, calculateRatingForIPO };
