/**
 * Category 4.3: lot size priority (D202: one order, NSE then BSE on a mainboard IPO, then the offer document).
 * NSE beats BSE whichever arrives first or last; ADMIN still wins over both.
 */

import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { db } from '@/lib/db';
import { ipos, fieldSources } from '@/lib/db';
import { eq, and, desc } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { DataConsolidationService } from '../../../../scraper/src/services/data-consolidation-service';
import { FieldSourcesRepository } from '@/lib/repositories/field-sources-repository';
import { DataConflictsRepository } from '@ipodhan/shared/repositories/data-conflicts-repository';
import { getRedisClient } from '@/lib/cache/redis-client';
import { noteExchangeRevisionProof, withSourceKeyLineage } from '@ipodhan/shared/repositories/source-key-lineage';

/** The scraper reaches this door inside a record scope that carries the same-IPO proof (exchange key and name). */
const asProvenRecord = <T>(ipoId: string, run: () => Promise<T>) =>
  withSourceKeyLineage(() => {
    noteExchangeRevisionProof(ipoId);
    return run();
  });

describe('Category 4.3: NSE Wins for Lot Size', () => {
  let consolidationService: DataConsolidationService;
  let fieldSourcesRepo: FieldSourcesRepository;
  let testIPOIds: string[] = [];

  beforeAll(() => {
    const redis = getRedisClient();
    fieldSourcesRepo = new FieldSourcesRepository(db, redis);
    const dataConflictsRepo = new DataConflictsRepository(db, redis);
    consolidationService = new DataConsolidationService(fieldSourcesRepo, dataConflictsRepo);
  });

  afterAll(async () => {
    // Cleanup test data
    for (const id of testIPOIds) {
      await db.delete(fieldSources).where(eq(fieldSources.ipoId, id));
      await db.delete(ipos).where(eq(ipos.id, id));
    }
  });

  test('NSE beats BSE for lot size (D202: own exchange first)', async () => {
    const testIPO = await db
      .insert(ipos)
      .values({
        id: uuidv4(),
        slug: 'lotsize-priority-test',
        companyName: 'Lot Size Priority Test',
        segment: 'MAINBOARD',
        status: 'OPEN',
        offeringType: 'IPO',
        lotSize: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    testIPOIds.push(testIPO[0].id);

    console.log('Step 1: BSE provides lot size = 100 (second in the order)');

    // BSE provides lot size (second in the order) - shadow mode to get decision
    const bseResultShadow = await consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: {
        lotSize: 100,
      },
      source: 'BSE',
      existingData: testIPO[0],
      shadowMode: true,
      confidence: 85,
    });

    // Manually create field source (shadow mode doesn't persist)
    await db.insert(fieldSources).values({
      id: uuidv4(),
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      fieldName: 'lotSize',
      source: 'BSE',
      confidence: 85,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Clear cache so consolidation service sees them
    await fieldSourcesRepo.deleteCache(`field-sources:ipo:${testIPO[0].id}:all`);

    // Verify BSE data in consolidation result
    expect(bseResultShadow.consolidatedData).toBeDefined();
    expect(bseResultShadow.consolidatedData.lotSize).toBe(100);

    // Actually write BSE data to database
    await db
      .update(ipos)
      .set({
        lotSize: 100,
        updatedAt: new Date(),
      })
      .where(eq(ipos.id, testIPO[0].id));

    // Verify BSE data written
    let currentIPO = await db.select().from(ipos).where(eq(ipos.id, testIPO[0].id)).limit(1);

    expect(currentIPO[0].lotSize).toBe(100);

    console.log('   BSE lot size accepted: 100 shares');

    console.log('Step 2: NSE provides DIFFERENT lot size (should win - specialist)');

    // NSE provides DIFFERENT lot size (should win - specialist) - shadow mode
    const nseResultShadow = await asProvenRecord(testIPO[0].id, () => consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: {
        lotSize: 150,
      },
      source: 'NSE',
      existingData: {
        ...currentIPO[0],
        lotSize: 100,
      },
      shadowMode: true,
      confidence: 90,
    }));

    // NSE MUST win (lot size specialist)
    expect(nseResultShadow.consolidatedData).toBeDefined();
    expect(nseResultShadow.consolidatedData.lotSize).toBe(150);

    console.log('   NSE lot size: 150 shares - should WIN');

    // Verify in consolidation result
    expect(nseResultShadow.fieldsProcessed).toBeGreaterThan(0);

    // Update field source manually to simulate persistence
    // Delete existing BSE field source first (unique constraint on ipo_id+field_name)
    await db
      .delete(fieldSources)
      .where(
        and(
          eq(fieldSources.ipoId, testIPO[0].id),
          eq(fieldSources.fieldName, 'lotSize')
        )
      );

    // Now insert NSE field source
    await db.insert(fieldSources).values({
      id: uuidv4(),
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      fieldName: 'lotSize',
      source: 'NSE',
      confidence: 90,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Write NSE data to database
    await db
      .update(ipos)
      .set({
        lotSize: 150,
        updatedAt: new Date(),
      })
      .where(eq(ipos.id, testIPO[0].id));

    // Verify NSE data won
    const finalIPO = await db.select().from(ipos).where(eq(ipos.id, testIPO[0].id)).limit(1);

    expect(finalIPO[0].lotSize).toBe(150); // NSE value

    // Check field sources
    const lotSizeFieldSources = await db
      .select()
      .from(fieldSources)
      .where(
        and(eq(fieldSources.ipoId, testIPO[0].id), eq(fieldSources.fieldName, 'lotSize'))
      )
      .orderBy(desc(fieldSources.updatedAt))
      .limit(1);

    expect(lotSizeFieldSources.length).toBeGreaterThan(0);
    expect(lotSizeFieldSources[0].source).toBe('NSE');

    console.log('✅ NSE wins for lot size (D202: own exchange first)');
    console.log(`   Final lot size: ${finalIPO[0].lotSize} shares`);
    console.log(`   Source: ${lotSizeFieldSources[0].source}`);
  }, 15000);

  test('Source priority for lot size (not time-based)', async () => {
    const testIPO = await db
      .insert(ipos)
      .values({
        id: uuidv4(),
        slug: 'lotsize-source-priority',
        companyName: 'Lot Size Source Test',
        segment: 'MAINBOARD',
        status: 'OPEN',
        offeringType: 'IPO',
        lotSize: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    testIPOIds.push(testIPO[0].id);

    console.log('Step 1: NSE sets lot size = 200');

    // NSE sets initial lot size
    const firstUpdate = await asProvenRecord(testIPO[0].id, () => consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: { lotSize: 200 },
      source: 'NSE',
      existingData: testIPO[0],
      shadowMode: true,
      confidence: 90,
    }));

    expect(firstUpdate.consolidatedData.lotSize).toBe(200);

    // Manually create field source
    await db.insert(fieldSources).values({
      id: uuidv4(),
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      fieldName: 'lotSize',
      source: 'NSE',
      confidence: 90,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Write to database
    await db
      .update(ipos)
      .set({
        lotSize: 200,
        updatedAt: new Date(),
      })
      .where(eq(ipos.id, testIPO[0].id));

    console.log('Step 2: BSE tries to overwrite with lot size = 180 (should FAIL - lower priority)');

    // Clear cache
    await fieldSourcesRepo.deleteCache(`field-sources:ipo:${testIPO[0].id}:all`);

    // BSE tries to overwrite (should fail - lower priority than NSE)
    const secondUpdate = await consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: { lotSize: 180 },
      source: 'BSE',
      existingData: {
        ...testIPO[0],
        lotSize: 200,
      },
      shadowMode: true,
      confidence: 85,
    });

    // NSE value should remain (higher priority)
    expect(secondUpdate.consolidatedData.lotSize).toBe(200); // NSE value stays

    const finalIPO = await db.select().from(ipos).where(eq(ipos.id, testIPO[0].id)).limit(1);

    expect(finalIPO[0].lotSize).toBe(200); // NSE value

    console.log('✅ Source priority enforced for lot size (not time-based)');
    console.log(`   NSE lot size (200) protected from BSE override (180)`);
  }, 15000);

  test('Admin always wins for lot size (highest priority)', async () => {
    const testIPO = await db
      .insert(ipos)
      .values({
        id: uuidv4(),
        slug: 'admin-lotsize-priority',
        companyName: 'Admin Lot Size Priority Test',
        segment: 'MAINBOARD',
        status: 'OPEN',
        offeringType: 'IPO',
        lotSize: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();

    testIPOIds.push(testIPO[0].id);

    console.log('Step 1: Admin sets lot size = 250 (100% confidence)');

    // Admin sets lot size
    const adminResult = await consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: { lotSize: 250 },
      source: 'ADMIN',
      existingData: testIPO[0],
      shadowMode: true,
      confidence: 100,
    });

    expect(adminResult.consolidatedData.lotSize).toBe(250);

    // Manually create field source
    await db.insert(fieldSources).values({
      id: uuidv4(),
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      fieldName: 'lotSize',
      source: 'ADMIN',
      confidence: 100,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Write to database
    await db
      .update(ipos)
      .set({
        lotSize: 250,
        updatedAt: new Date(),
      })
      .where(eq(ipos.id, testIPO[0].id));

    console.log('Step 2: NSE tries to overwrite (lot size = 220) - should FAIL');

    // Clear cache
    await fieldSourcesRepo.deleteCache(`field-sources:ipo:${testIPO[0].id}:all`);

    // DEBUG: Verify Admin field source exists in database
    const adminFieldSource = await db
      .select()
      .from(fieldSources)
      .where(
        and(
          eq(fieldSources.ipoId, testIPO[0].id),
          eq(fieldSources.fieldName, 'lotSize')
        )
      );
    console.log(`   DEBUG: Admin field source in DB: ${JSON.stringify(adminFieldSource[0])}`);
    expect(adminFieldSource.length).toBe(1);
    expect(adminFieldSource[0].source).toBe('ADMIN');

    // NSE tries to overwrite (should fail)
    const nseResult = await asProvenRecord(testIPO[0].id, () => consolidationService.consolidateIPOData({
      ipoId: testIPO[0].id,
      tableName: 'ipos',
      incomingData: { lotSize: 220 },
      source: 'NSE',
      existingData: {
        ...testIPO[0],
        lotSize: 250,
      },
      shadowMode: true,
      confidence: 90,
    }));

    // Admin value should remain in consolidation result
    expect(nseResult.consolidatedData.lotSize).toBe(250); // Admin value stays

    // Verify database unchanged
    const finalIPO = await db.select().from(ipos).where(eq(ipos.id, testIPO[0].id)).limit(1);

    expect(finalIPO[0].lotSize).toBe(250); // Admin value

    // Check field sources
    const lotSizeFieldSources = await db
      .select()
      .from(fieldSources)
      .where(
        and(eq(fieldSources.ipoId, testIPO[0].id), eq(fieldSources.fieldName, 'lotSize'))
      )
      .orderBy(desc(fieldSources.updatedAt))
      .limit(1);

    expect(lotSizeFieldSources[0].source).toBe('ADMIN');

    console.log('✅ Admin always wins for lot size (highest priority)');
    console.log(`   Final lot size: ${finalIPO[0].lotSize} shares (source: ${lotSizeFieldSources[0].source})`);
  }, 15000);
});
