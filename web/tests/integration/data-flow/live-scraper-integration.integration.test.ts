/**
 * Category 1.2: Real Scraper Output Integration
 *
 * Objective: Test consolidation with a real NSE answer, through the scraper's own parser
 * Test Data: a stored copy of NSE's current-issue board (captured 2026-10-03). No test calls a live exchange.
 *
 * Expected Results:
 * - Price band and dates are taken from NSE; its issue size is not (OD-263)
 * - Consolidation decisions logged (shadow mode)
 */

import { describe, test, expect, beforeAll } from 'vitest';
import { db } from '@/lib/db';
import { ipos, fieldSources } from '@/lib/db';
import { eq } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { DataConsolidationService } from '../../../../scraper/src/services/data-consolidation-service';
import { FieldSourcesRepository } from '@/lib/repositories/field-sources-repository';
import { DataConflictsRepository } from '@ipodhan/shared/repositories/data-conflicts-repository';
import { getRedisClient } from '@/lib/cache/redis-client';
import { generateIPOSlug } from '@ipodhan/shared/utils/slug';
import { transformIPOData } from '../../../../scraper/src/scrapers/nse-api-client';
import currentIssueBoard from '../../../../scraper/tests/fixtures/nse/ipo-current-issue.live-2026-10-03.json';

describe('Category 1.2: Real Scraper Output Integration', () => {
  let consolidationService: DataConsolidationService;

  beforeAll(() => {
    // Initialize consolidation service with repositories
    const redis = getRedisClient();
    const fieldSourcesRepo = new FieldSourcesRepository(db, redis);
    const dataConflictsRepo = new DataConflictsRepository(db, redis);
    consolidationService = new DataConsolidationService(fieldSourcesRepo, dataConflictsRepo);
  });

  test('Stored NSE answer → scraper parser → Consolidation (Shadow Mode)', async () => {
    const boardRows = currentIssueBoard.filter((row) => row.series === 'EQ');
    expect(boardRows.length).toBeGreaterThan(0);

    for (const row of boardRows) {
      const scraped = transformIPOData(row, 'ipo');
      // A test-only slug: the real company's slug may already belong to another file's fixture.
      const [existing] = await db
        .insert(ipos)
        .values({
          id: uuidv4(),
          slug: `stored-nse-${generateIPOSlug(scraped.companyName)}`,
          companyName: `Stored NSE ${scraped.companyName}`,
          segment: 'MAINBOARD',
          status: 'OPEN',
          offeringType: 'IPO',
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning();

      try {
        const result = await consolidationService.consolidateIPOData({
          ipoId: existing.id,
          tableName: 'ipos',
          incomingData: {
            // NSE's board prints a share count under `issueSize`; in rupees it is not the issue size (OD-263).
            issueSize: Number(row.issueSize) * scraped.priceRangeMin!,
            priceRangeMin: scraped.priceRangeMin,
            priceRangeMax: scraped.priceRangeMax,
            openDate: scraped.openDate,
            closeDate: scraped.closeDate,
          },
          source: 'NSE',
          existingData: existing,
          shadowMode: true,
          confidence: 95,
        });

        expect(result.errors).toEqual([]);
        const chosen = Object.fromEntries(result.fieldResults.map((f) => [f.fieldName, f.finalValue]));
        expect(Number(chosen.priceRangeMin)).toBe(scraped.priceRangeMin);
        expect(Number(chosen.priceRangeMax)).toBe(scraped.priceRangeMax);
        expect(chosen.openDate).toBe('2026-09-30');
        expect(chosen.closeDate).toBe('2026-10-05');
        expect(chosen.issueSize ?? null).toBeNull();
      } finally {
        await db.delete(ipos).where(eq(ipos.id, existing.id));
      }
    }
  });

  test('Consolidation service handles missing data gracefully', async () => {
    // Create a test IPO
    const testIPO = await db
      .insert(ipos)
      .values({
        id: uuidv4(),
        slug: 'test-consolidation-missing-data',
        companyName: 'Test Consolidation Company',
        segment: 'MAINBOARD',
        status: 'UPCOMING',
        offeringType: 'IPO',
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    // Run consolidation with empty incoming data
    const result = await consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: {}, // Empty data
      source: 'NSE',
      existingData: testIPO[0],
      shadowMode: true,
    });

    // Should complete without errors
    expect(result).toBeDefined();
    expect(result.errors.length).toBe(0);
    expect(result.fieldsProcessed).toBe(0); // No fields to process

    console.log('✅ Consolidation service handles empty data gracefully');

    // Cleanup
    await db.delete(ipos).where(eq(ipos.id, testIPO[0].id));
  });

  test('Shadow mode prevents database writes', async () => {
    // Create a test IPO with initial data
    const initialLotSize = 100;
    const testIPO = await db
      .insert(ipos)
      .values({
        id: uuidv4(),
        slug: 'test-shadow-mode-no-writes',
        companyName: 'Test Shadow Mode Company',
        segment: 'MAINBOARD',
        status: 'OPEN',
        offeringType: 'IPO',
        lotSize: initialLotSize,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    // Run consolidation in shadow mode with different lot size
    const newLotSize = 150;
    const result = await consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: {
        lotSize: newLotSize,
      },
      source: 'NSE',
      existingData: testIPO[0],
      shadowMode: true, // Should NOT write to DB
    });

    // Consolidation should complete
    expect(result).toBeDefined();

    // Verify database was NOT updated (shadow mode)
    const finalIPO = await db
      .select()
      .from(ipos)
      .where(eq(ipos.id, testIPO[0].id))
      .limit(1);

    expect(finalIPO[0].lotSize).toBe(initialLotSize); // Should still be original value
    expect(finalIPO[0].lotSize).not.toBe(newLotSize);

    console.log('✅ Shadow mode prevented database write (lot size unchanged)');

    // Cleanup
    await db.delete(ipos).where(eq(ipos.id, testIPO[0].id));
  });
});
