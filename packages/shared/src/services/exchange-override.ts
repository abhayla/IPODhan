/**
 * OD-106 / OD-117 / §2.7 ("the only system releases of an admin hold are a relaunch (OD-120) and a
 * newer E-1 exchange value (OD-106, OD-117)") / §9.2 items 7 and 28(a).
 *
 * `applyExchangeOverride` is the ONE system path that replaces an admin-held value. In one
 * transaction, under the `ipos` row lock `writeAdminFieldValue` takes first (so an admin save and
 * this release serialise, §9.2 item 19), it:
 *   1. re-reads the hold and the admin's provenance row (a hold released or re-saved since the walk
 *      read the sources is judged on what is stored NOW);
 *   2. decides with `decideExchangeOverride` (exchange-override-rule.ts), the ONE decision for
 *      every release: only the highest-ranked exchange that states the field may release (OD-141),
 *      and its answer must differ from the admin value AND from what that exchange said at the
 *      admin's save. A failed or unknown top-ranked read keeps the admin value. A
 *      hold saved before `exchangeAtSave` was recorded has an UNKNOWN baseline: it is rebuilt from
 *      the ADMIN row's `previous_value` when `previous_source` is that exchange, otherwise this
 *      held read's answer is stored as the baseline (no replacement on this read). Either is
 *      written to the ADMIN row's lineage in THIS transaction, so the next read compares with it;
 *   3. writes the exchange value, with the exchange as its `field_sources` source (the keep-ADMIN
 *      rule of FieldSourcesRepository is bypassed deliberately, for this path only); the admin's
 *      value stays as `previous_value` and in the audit row;
 *   4. releases the hold (is_protected = false; the row and its edit note are kept);
 *   5. writes an audit row, actor SYSTEM, reason OD-106/OD-141, with the admin and exchange values.
 * When the hold is KEPT but a lower-ranked exchange published a newer value, that value is added to
 * the admin queue as ONE disagreement row (OD-141, OD-63; `data_conflicts`, deduped per source and
 * admin value and value by `suggestion_key`), in the same transaction. Every stamp is the database clock (F-210).
 * The alert is NOT sent here: a rolled-back release must not alert. The caller sends it after
 * commit from the returned facts (`scraper/src/services/exchange-override-hook.ts`).
 */
import { and, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../db/schema';
import { auditLogs, fieldProtectionMetadata, fieldSources, ipoDetails, listingPerformance } from '../db/schema';
import { createHash } from 'node:crypto';
import { readDatabaseNow } from '../db/database-clock';
import { protectionTableName } from './field-hold';
import { clearHeldReadStamps } from '../repositories/ipo-field-plan-repository';
import {
  decideExchangeOverride,
  isExchangeOverrideField,
  normalizeExchangeValue,
  resolveExchangeBaseline,
  type ExchangeAnswer,
  type ExchangeBaseline,
  type ExchangeBaselineOrigin,
  type ExchangeOverrideSource,
} from './exchange-override-rule';
import { scraperWriteBlockSqlColumns, scraperWriteBlockedRaw } from './scraper-write-block';

type Db = NodePgDatabase<typeof schema>;

export const EXCHANGE_OVERRIDE_ACTOR = 'SYSTEM';
export const EXCHANGE_OVERRIDE_AUDIT_ACTION = 'Exchange Override';

export interface ExchangeOverrideInput {
  ipoId: string;
  tableName: string;
  /** '' on a one-row table (the only kind this path writes). */
  rowKey: string;
  /** camelCase, as field_sources and field_protection_metadata store it. */
  fieldName: string;
  /** This pass's ranked answers (witness shape). */
  answers: readonly ExchangeAnswer[];
  /** Unused for stamps (the database clock stamps every write, F-210); kept for callers' logs. */
  now?: Date;
}

/** OD-141: the evidence origin of a lower-ranked exchange's newer value in the admin queue. */
export const LOWER_RANK_EXCHANGE_ORIGIN = 'OD141_LOWER_RANK_EXCHANGE';

/**
 * One queue row per (IPO, field, admin value, exchange, value): the same exchange value against the
 * same admin value is never queued twice (a dismissed value does not come back), but after the
 * admin saves a DIFFERENT value the same exchange value disagrees with a new decision and is queued
 * again (round-4 MINOR, #1287).
 */
export function lowerRankDisagreementKey(
  ipoId: string,
  tableName: string,
  rowKey: string,
  fieldName: string,
  adminValue: string | null,
  source: string,
  value: string | null
): string {
  return createHash('sha256')
    .update(
      `${LOWER_RANK_EXCHANGE_ORIGIN}|${ipoId}|${tableName}|${rowKey}|${fieldName}|admin=${adminValue ?? ''}|${source}|${value ?? ''}`
    )
    .digest('hex');
}

export type ExchangeOverrideResult =
  | {
      kind: 'REPLACED';
      ipoId: string;
      slug: string;
      companyName: string;
      status: string;
      tableName: string;
      fieldName: string;
      source: ExchangeOverrideSource;
      adminValue: unknown;
      exchangeValue: unknown;
      exchangeAtSave: ExchangeBaseline | null;
      auditId: string;
    }
  | {
      kind: 'SKIPPED';
      reason: string;
      baselineRecorded?: ExchangeBaseline;
      /** OD-141: a lower-ranked exchange's newer value put in the admin queue (id null = already there). */
      disagreement?: { source: ExchangeOverrideSource; value: string | null; topSource: ExchangeOverrideSource; conflictId: string | null };
    };

function stringify(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

function tableOf(tableName: string): (PgTable & Record<string, unknown>) | null {
  if (tableName === 'ipos') return schema.ipos as never;
  if (tableName === 'ipo_details') return ipoDetails as never;
  return null;
}

export async function applyExchangeOverride(db: Db, input: ExchangeOverrideInput): Promise<ExchangeOverrideResult> {
  const { ipoId, tableName, fieldName } = input;
  const rowKey = input.rowKey ?? '';
  if (rowKey !== '' || !isExchangeOverrideField(tableName, fieldName)) {
    return { kind: 'SKIPPED', reason: `${tableName}.${fieldName}${rowKey ? ` row ${rowKey}` : ''} is not an OD-106 override field` };
  }
  const table = tableOf(tableName)!;
  const cols = getTableColumns(table) as unknown as Record<string, { columnType: string; name: string }>;
  const column = cols[fieldName];
  if (!column) return { kind: 'SKIPPED', reason: `${tableName} has no field ${fieldName}` };

  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const now = await readDatabaseNow(tx as never);
    const locked = await tx.execute(
      sql`SELECT slug, company_name, status::text AS status FROM ipos WHERE id = ${ipoId}::uuid FOR NO KEY UPDATE`
    );
    const ipo = locked.rows[0] as { slug?: string; company_name?: string; status?: string } | undefined;
    if (!ipo?.slug) return { kind: 'SKIPPED', reason: `IPO ${ipoId} not found` } as const;

    const holdTable = protectionTableName(tableName, rowKey);
    const [hold] = await tx
      .select({ id: fieldProtectionMetadata.id })
      .from(fieldProtectionMetadata)
      .where(
        and(
          eq(fieldProtectionMetadata.ipoId, ipoId),
          eq(fieldProtectionMetadata.tableName, holdTable),
          eq(fieldProtectionMetadata.fieldName, fieldName),
          eq(fieldProtectionMetadata.isProtected, true)
        )
      )
      .limit(1);
    if (!hold) return { kind: 'SKIPPED', reason: 'no admin hold on the field any more' } as const;

    const [provenance] = await tx
      .select({
        id: fieldSources.id,
        source: fieldSources.source,
        lineage: fieldSources.dataLineage,
        previousSource: fieldSources.previousSource,
        previousValue: fieldSources.previousValue,
      })
      .from(fieldSources)
      .where(
        and(
          eq(fieldSources.ipoId, ipoId),
          eq(fieldSources.tableName, tableName),
          eq(fieldSources.rowKey, rowKey),
          eq(fieldSources.fieldName, fieldName)
        )
      )
      .limit(1);
    const resolved = provenance ? resolveExchangeBaseline(provenance) : null;
    if (!resolved) return { kind: 'SKIPPED', reason: 'NO_ADMIN_PROVENANCE' } as const;
    const priorOrigin = ((provenance!.lineage ?? {}) as { exchangeBaselineOrigin?: Record<string, ExchangeBaselineOrigin> })
      .exchangeBaselineOrigin;

    const rowWhere = tableName === 'ipos' ? eq((cols as never as { id: never }).id, ipoId as never) : eq((cols as never as { ipoId: never }).ipoId, ipoId as never);
    const current = (await tx.select({ v: cols[fieldName] as never }).from(table as never).where(rowWhere).limit(1)) as Array<{ v: unknown }>;
    if (current.length === 0) return { kind: 'SKIPPED', reason: `${tableName} has no row for IPO ${ipoId}` } as const;
    const adminValue = current[0].v ?? null;

    const decision = decideExchangeOverride({ adminValue, exchangeAtSave: resolved.baseline, answers: input.answers });
    const recorded = decision.kind === 'KEEP' ? decision.baseline ?? {} : {};
    const exchangeAtSave: ExchangeBaseline = { ...resolved.baseline, ...recorded };
    const origin: Record<string, ExchangeBaselineOrigin> = { ...(priorOrigin ?? {}) };
    for (const src of resolved.rebuilt) origin[src] = 'PREVIOUS_VALUE';
    for (const src of Object.keys(recorded)) origin[src] = 'FIRST_HELD_READ';

    if (decision.kind === 'KEEP') {
      // A baseline that was unknown and is now known (rebuilt or first-read) is stored on the ADMIN
      // row in this transaction, under the same lock as the read, so the next held read compares
      // with it. `exchangeAtSave` is replaced whole by the admin's next save (jsonb ||).
      if (resolved.rebuilt.length > 0 || Object.keys(recorded).length > 0) {
        await tx
          .update(fieldSources)
          .set({
            dataLineage: sql`COALESCE(${fieldSources.dataLineage}, '{}'::jsonb) || ${JSON.stringify({
              exchangeAtSave,
              exchangeBaselineOrigin: origin,
              exchangeBaselineAt: now.toISOString(),
            })}::jsonb`,
          })
          .where(and(eq(fieldSources.id, provenance!.id), eq(fieldSources.source, 'ADMIN')));
      }
      let disagreement: Extract<ExchangeOverrideResult, { kind: 'SKIPPED' }>['disagreement'];
      const lower = decision.lowerRankDisagreement;
      if (lower) {
        // OD-141: a lower-ranked exchange's newer value is a disagreement for the admin, never a release.
        const value = normalizeExchangeValue(lower.value);
        const admin = normalizeExchangeValue(adminValue);
        const inserted = await tx
          .insert(schema.dataConflicts)
          .values({
            ipoId,
            tableName,
            rowKey,
            fieldName,
            source1: 'ADMIN',
            value1: admin,
            source2: lower.source,
            value2: value,
            severity: 'WARNING',
            resolutionReason: null,
            suggestionKey: lowerRankDisagreementKey(ipoId, tableName, rowKey, fieldName, admin, lower.source, value),
            evidence: {
              origin: LOWER_RANK_EXCHANGE_ORIGIN,
              rule: 'OD-141',
              topSource: lower.topSource,
              keptBecause: decision.reason,
              exchangeAtSave,
            },
            detectedAt: sql`now()`,
            createdAt: sql`now()`,
          } as never)
          .onConflictDoNothing({ target: schema.dataConflicts.suggestionKey })
          .returning({ id: schema.dataConflicts.id });
        disagreement = { source: lower.source, value, topSource: lower.topSource, conflictId: inserted[0]?.id ?? null };
      }
      return {
        kind: 'SKIPPED',
        reason: decision.reason,
        ...(Object.keys(recorded).length > 0 ? { baselineRecorded: recorded } : {}),
        ...(disagreement ? { disagreement } : {}),
      } as const;
    }

    // Every OD-106 field is a date column; it takes the IST day as YYYY-MM-DD (a Date's own
    // .toISOString() day is the UTC one, ist-timezone.md). Not imported from admin-field-write so
    // the scraper's walk deps do not load the admin module's table map.
    const isDateColumn = column.columnType === 'PgDateString' || column.columnType === 'PgDate';
    const exchangeValue = normalizeExchangeValue(decision.value);
    if (!isDateColumn || exchangeValue === null || !/^\d{4}-\d{2}-\d{2}$/.test(exchangeValue)) {
      return {
        kind: 'SKIPPED',
        reason: `${decision.source}'s value ${JSON.stringify(decision.value)} for ${tableName}.${fieldName} is not a date this path writes`,
      } as const;
    }

    const overrideLineage = {
      method: 'EXCHANGE_OVERRIDE',
      rule: 'OD-106',
      releaseRule: 'OD-141',
      source: decision.source,
      exchangeValue: stringify(exchangeValue),
      adminValue: stringify(adminValue),
      exchangeAtSave,
      ...(resolved.rebuilt.length > 0 ? { exchangeBaselineOrigin: origin } : {}),
      releasedHoldAt: now.toISOString(),
    };
    // Deliberately a direct upsert: FieldSourcesRepository keeps an ADMIN row's attribution against
    // every other writer (§9.2 item 19); OD-106 is the one case the exchange takes it back.
    await tx
      .insert(fieldSources)
      .values({
        ipoId,
        tableName,
        rowKey,
        fieldName,
        source: decision.source,
        confidence: 100,
        previousValue: stringify(adminValue),
        previousSource: provenance?.source ?? null,
        dataLineage: overrideLineage,
        updatedBy: EXCHANGE_OVERRIDE_ACTOR,
        updatedAt: now,
        createdAt: now,
      } as never)
      .onConflictDoUpdate({
        target: [fieldSources.ipoId, fieldSources.tableName, fieldSources.rowKey, fieldSources.fieldName],
        set: {
          source: decision.source,
          confidence: 100,
          previousValue: stringify(adminValue),
          previousSource: provenance?.source ?? null,
          dataLineage: sql`COALESCE(${fieldSources.dataLineage}, '{}'::jsonb) || ${JSON.stringify(overrideLineage)}::jsonb`,
          updatedBy: EXCHANGE_OVERRIDE_ACTOR,
          updatedAt: now,
        } as never,
      });

    await tx
      .update(fieldProtectionMetadata)
      .set({
        isProtected: false,
        autoProtected: false,
        editNote: `Released by OD-106: ${decision.source} now says ${stringify(exchangeValue)} (admin had ${stringify(adminValue) ?? 'empty'})`,
        updatedAt: now,
      })
      .where(eq(fieldProtectionMetadata.id, hold.id));
    // Written after the release, so the database guard sees an unlocked value.
    await tx
      .update(table as never)
      .set({ [fieldName]: exchangeValue, updatedAt: now } as never)
      .where(rowWhere);
    await clearHeldReadStamps(tx as never, ipoId, { tableName, fieldName, rowKey });

    const [audit] = await tx
      .insert(auditLogs)
      .values({
        timestamp: now,
        adminUser: EXCHANGE_OVERRIDE_ACTOR,
        actionType: EXCHANGE_OVERRIDE_AUDIT_ACTION,
        ipoId,
        tableName,
        fieldName,
        oldValue: stringify(adminValue),
        newValue: stringify(exchangeValue),
        details: { reason: 'OD-106', ...overrideLineage, rowKey },
        success: true,
        createdAt: now,
      })
      .returning({ id: auditLogs.id });

    return {
      kind: 'REPLACED',
      ipoId,
      slug: ipo.slug,
      companyName: ipo.company_name ?? ipo.slug,
      status: ipo.status ?? 'UNKNOWN',
      tableName,
      fieldName,
      source: decision.source,
      adminValue,
      exchangeValue,
      exchangeAtSave,
      auditId: audit.id,
    } as const;
  });
}

/** The listing price fields an exchange takes back together: the price, its twin and the gain worked from it. */
const LISTING_PRICE_FIELDS = ['listingPrice', 'listingOpenPrice', 'listingGainPercent'];

export interface ExchangeListingPriceInput {
  ipoId: string;
  /** The daily file's opening price on listing day. */
  open: number;
  gainPercent: number | null;
  source: ExchangeOverrideSource;
  url: string;
  tool: string;
  /** The file's other figures for the day; a locked IPO takes only the ones it has blank. */
  day: { symbol: string | null; listingDate: string; issuePrice: number | null; high: number; low: number; close: number };
}

export interface ExchangeListingPriceResult {
  /** An admin hid the IPO: nothing may be written. */
  hidden: boolean;
  /** An admin locked the IPO: its listing price and blank day figures are written here and nowhere else. */
  ipoLocked: boolean;
  /** An admin holds the listing price field. */
  fieldHeld: boolean;
  replaced: { slug: string; companyName: string; oldPrice: number | null; newPrice: number; auditId: string } | null;
  /** Blank figures of a locked IPO that were filled. Not a replacement: no alert. */
  filled: { price: boolean; high: boolean; low: boolean; close: boolean };
}

const DAY_FIGURES = [
  ['high', 'listingHighPrice'],
  ['low', 'listingLowPrice'],
  ['close', 'listingClosePrice'],
] as const;

/** An admin field record, a hold (released ones too) or an admin's audit row on the listing price. */
async function adminTouchedListingPrice(db: Db, ipoId: string): Promise<boolean> {
  const found = await db.execute(sql`
    SELECT 1 FROM field_sources WHERE ipo_id = ${ipoId}::uuid AND table_name = 'listing_performance'
       AND field_name IN ('listingPrice', 'listingOpenPrice') AND source = 'ADMIN'
    UNION ALL SELECT 1 FROM field_protection_metadata WHERE ipo_id = ${ipoId}::uuid AND table_name = 'listing_performance'
       AND field_name IN ('listingPrice', 'listingOpenPrice')
    UNION ALL SELECT 1 FROM audit_logs WHERE ipo_id = ${ipoId}::uuid AND table_name IN ('listing_performance', 'listingPerformance')
       AND (field_name IS NULL OR field_name IN ('listingPrice', 'listingOpenPrice')) AND admin_user <> ${EXCHANGE_OVERRIDE_ACTOR}
    LIMIT 1`);
  return found.rows.length > 0;
}

/**
 * The daily file agrees with the stored price: recorded on the price's field record without changing who set it.
 * The value is stored with the mark, so a price saved later is read again.
 */
async function confirmListingPrice(db: Db, ipoId: string, source: ExchangeOverrideSource, price: number, tool: string, url: string): Promise<void> {
  const mark = JSON.stringify({ confirmedBy: source, confirmedValue: price.toFixed(2), confirmedUrl: url });
  await db
    .insert(fieldSources)
    .values({ ipoId, tableName: 'listing_performance', rowKey: '', fieldName: 'listingPrice', source, confidence: 95, dataLineage: JSON.parse(mark), updatedBy: tool } as never)
    .onConflictDoUpdate({
      target: [fieldSources.ipoId, fieldSources.tableName, fieldSources.rowKey, fieldSources.fieldName],
      set: { dataLineage: sql`COALESCE(${fieldSources.dataLineage}, '{}'::jsonb) || ${mark}::jsonb` },
    });
}

/**
 * D136 / D233 (OD-384): the exchange's listing price replaces an admin's, whether the admin holds the field or locked
 * the IPO. In one transaction under the `ipos` row lock: release the field holds, then write (the write comes after the
 * release so the database guard sees an unheld value), record the exchange as the source and audit it. The IPO lock
 * stays, and so does every stored value. A lock protects values, not blanks: a locked IPO's blank price, high, low or
 * close is filled here. With no admin hold or lock this does nothing: the normal write path applies.
 *
 * On a locked IPO a price with no open price and no trace of an admin is one the report step wrote (the day-1 close):
 * it is filled over like a blank, so no alert or audit row names an admin who never typed it. A held or locked price
 * that already equals the file is marked as confirmed, so the daily file is not read for it again.
 */
export async function applyExchangeListingPrice(db: Db, input: ExchangeListingPriceInput): Promise<ExchangeListingPriceResult> {
  const { ipoId, open, gainPercent, source, url, tool, day } = input;
  return db.transaction(async (txRaw) => {
    const tx = txRaw as unknown as Db;
    const locked = await tx.execute(
      sql`SELECT slug, company_name, ${scraperWriteBlockSqlColumns()} FROM ipos WHERE id = ${ipoId}::uuid FOR NO KEY UPDATE`
    );
    const ipo = locked.rows[0] as unknown as ({ slug: string; company_name: string } & Parameters<typeof scraperWriteBlockedRaw>[0]) | undefined;
    const block = scraperWriteBlockedRaw(ipo);
    const holds = await tx.execute(sql`
      SELECT field_name FROM field_protection_metadata
       WHERE ipo_id = ${ipoId}::uuid AND table_name = 'listing_performance' AND is_protected = true`);
    const held = new Set((holds.rows as Array<{ field_name: string }>).map((r) => r.field_name));
    const state = { hidden: block.hidden, ipoLocked: block.locked, fieldHeld: held.has('listingPrice') || held.has('listingOpenPrice') };
    const filled = { price: false, high: false, low: false, close: false };
    const none = { ...state, replaced: null, filled };
    if (!ipo || state.hidden || !(open > 0)) return none;
    // The gain is worked from the price, so it follows the price wherever the price is written: a hold on the gain
    // alone never leaves an old percentage beside a new price.
    const releaseGainHold = async (): Promise<void> => {
      if (!held.has('listingGainPercent') || gainPercent === null) return;
      await tx
        .update(fieldProtectionMetadata)
        .set({ isProtected: false, autoProtected: false, editNote: `Released: the gain follows the ${source} listing price ${open.toFixed(2)}`, updatedAt: await readDatabaseNow(tx as never) })
        .where(
          and(
            eq(fieldProtectionMetadata.ipoId, ipoId),
            eq(fieldProtectionMetadata.tableName, 'listing_performance'),
            eq(fieldProtectionMetadata.fieldName, 'listingGainPercent'),
            eq(fieldProtectionMetadata.isProtected, true)
          )
        );
    };
    if (!(state.fieldHeld || state.ipoLocked)) {
      await releaseGainHold();
      return none;
    }

    const found = await tx.execute(sql`
      SELECT listing_price::float8 AS price, listing_open_price::float8 AS open, listing_high_price::float8 AS high,
             listing_low_price::float8 AS low, listing_close_price::float8 AS close, data_source::text AS data_source
        FROM listing_performance WHERE ipo_id = ${ipoId}::uuid FOR UPDATE`);
    const stored = found.rows[0] as
      | (Record<'price' | 'open' | 'high' | 'low' | 'close', number | null> & { data_source: string | null })
      | undefined;
    if (!stored && !state.ipoLocked) return none;
    const oldPrice = Number(stored?.open) > 0 ? Number(stored?.open) : Number(stored?.price) > 0 ? Number(stored?.price) : null;
    // Every admin save leaves a hand-entered row, a field record, a hold or an audit row.
    const reportWritten =
      !!stored && state.ipoLocked && !state.fieldHeld && !(Number(stored.open) > 0) && stored.data_source !== 'MANUAL' &&
      !(await adminTouchedListingPrice(tx, ipoId));
    // A held blank is an admin's value and is replaced like any other; a blank under a lock alone is only filled.
    const fillPrice = state.ipoLocked && (!stored || reportWritten || (oldPrice === null && !state.fieldHeld));
    const replacePrice =
      !fillPrice && !!stored && (oldPrice !== null || state.fieldHeld) && !(Number(stored.price) === open && Number(stored.open) === open);
    const figures: Partial<Record<'listingHighPrice' | 'listingLowPrice' | 'listingClosePrice', string>> = {};
    if (state.ipoLocked) {
      for (const [key, field] of DAY_FIGURES) {
        if (held.has(field) || Number(stored?.[key]) > 0 || !(day[key] > 0)) continue;
        figures[field] = day[key].toFixed(2);
        filled[key] = true;
      }
    }
    filled.price = fillPrice;
    if (!fillPrice && !replacePrice && !!stored && Number(stored.price) === open && Number(stored.open) === open) {
      await confirmListingPrice(tx, ipoId, source, open, tool, url);
    }
    if (!fillPrice && !replacePrice && Object.keys(figures).length === 0) return none;

    const now = await readDatabaseNow(tx as never);
    const newText = open.toFixed(2);
    const oldText = oldPrice === null ? null : oldPrice.toFixed(2);
    if (replacePrice) {
      await tx
        .update(fieldProtectionMetadata)
        .set({ isProtected: false, autoProtected: false, editNote: `Released by D233: ${source} listing price is ${newText} (admin had ${oldText ?? 'empty'})`, updatedAt: now })
        .where(
          and(
            eq(fieldProtectionMetadata.ipoId, ipoId),
            eq(fieldProtectionMetadata.tableName, 'listing_performance'),
            inArray(fieldProtectionMetadata.fieldName, LISTING_PRICE_FIELDS),
            eq(fieldProtectionMetadata.isProtected, true)
          )
        );
    }
    if (fillPrice) await releaseGainHold();
    const priceValues =
      fillPrice || replacePrice
        ? {
            listingPrice: open,
            listingOpenPrice: newText,
            // A filled price with no gain to work keeps what is stored; a replaced price takes the new gain, or none.
            ...(fillPrice && gainPercent === null ? {} : { listingGainPercent: gainPercent === null ? null : gainPercent.toFixed(2) }),
          }
        : {};
    if (stored) {
      await tx
        .update(listingPerformance)
        .set({ ...priceValues, ...figures, lastUpdated: now })
        .where(eq(listingPerformance.ipoId, ipoId));
    } else {
      await tx.insert(listingPerformance).values({
        ipoId,
        symbol: day.symbol,
        companyName: ipo.company_name,
        listingDate: day.listingDate,
        ...(day.issuePrice === null ? {} : { issuePrice: day.issuePrice }),
        ...priceValues,
        ...figures,
        dataSource: 'SCRAPER',
        lastUpdated: now,
      });
    }

    const lineage = replacePrice
      ? { tool, url, method: 'EXCHANGE_OVERRIDE', rule: 'D233', adminValue: oldText, exchangeValue: newText }
      : { tool, url };
    const sourced: Array<[string, string | null]> = [
      ...(fillPrice || replacePrice ? ([['listingPrice', oldText], ['listingOpenPrice', oldText]] as Array<[string, string | null]>) : []),
      ...(filled.close ? ([['listingClosePrice', null]] as Array<[string, string | null]>) : []),
    ];
    for (const [fieldName, previousValue] of sourced) {
      const set = {
        source,
        confidence: replacePrice && previousValue !== null ? 100 : 95,
        previousValue,
        previousSource: previousValue === null ? null : sql`${fieldSources.source}`,
        dataLineage: sql`COALESCE(${fieldSources.dataLineage}, '{}'::jsonb) || ${JSON.stringify(lineage)}::jsonb`,
        updatedBy: replacePrice ? EXCHANGE_OVERRIDE_ACTOR : tool,
        updatedAt: now,
      };
      await tx
        .insert(fieldSources)
        .values({ ipoId, tableName: 'listing_performance', rowKey: '', fieldName, ...set, previousSource: null, dataLineage: lineage, createdAt: now } as never)
        .onConflictDoUpdate({ target: [fieldSources.ipoId, fieldSources.tableName, fieldSources.rowKey, fieldSources.fieldName], set: set as never });
    }
    if (!replacePrice) return { ...state, replaced: null, filled };
    const [audit] = await tx
      .insert(auditLogs)
      .values({
        timestamp: now,
        adminUser: EXCHANGE_OVERRIDE_ACTOR,
        actionType: EXCHANGE_OVERRIDE_AUDIT_ACTION,
        ipoId,
        tableName: 'listing_performance',
        fieldName: 'listingPrice',
        oldValue: oldText,
        newValue: newText,
        details: { reason: 'D233', ...lineage, ipoLocked: state.ipoLocked, releasedFieldHold: state.fieldHeld },
        success: true,
        createdAt: now,
      })
      .returning({ id: auditLogs.id });
    return { ...state, filled, replaced: { slug: ipo.slug, companyName: ipo.company_name, oldPrice, newPrice: open, auditId: audit.id } };
  });
}
