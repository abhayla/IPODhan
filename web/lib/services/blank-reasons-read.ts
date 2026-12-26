/**
 * OD-312: collects, for one IPO, what has a value and what evidence exists for each blank, and applies
 * lib/ipo-detail/blank-reason.ts. The page and /api/ipos/[slug] both call this, so they cannot disagree.
 * Server-only.
 */
import { desc, eq, and, inArray, isNull } from 'drizzle-orm';
import { documentFetchState, documentFieldStates, fieldExtractionFailures, fieldSources, ipoFieldPlan } from '@ipodhan/shared/db/schema';
import { istDayIso } from '@ipodhan/shared/utils/ist-day';
import { PromotersRepository } from '@ipodhan/shared/repositories/promoters-repository';
import { IpoRiskFactorsRepository } from '@ipodhan/shared/repositories/ipo-risk-factors-repository';
import { IpoIntermediariesRepository } from '@ipodhan/shared/repositories/ipo-intermediaries-repository';
import { SellingShareholderRepository } from '@/lib/repositories/selling-shareholder-repository';
import { sellersShown } from '@/lib/ipo-detail/sellers-shown';
import { db } from '@/lib/db';
import { logger } from '@/lib/logger';
import { switchOn } from '@ipodhan/shared/utils/slot-switches';
import { getRedisClient } from '@/lib/cache/redis-client';
import { notApplicableFieldKeys, type ApplicabilityIpo } from '@/lib/ipo-field-applicability';
import { hasFinancialsContent } from '@/components/ipo/charts/FinancialPerformanceCharts/utils';
import { statedReturns } from '@/lib/ipo-detail/document-financials';
import { computedUpiCutoff } from '@/lib/ipo-detail/derived-fields';
import { refusedColumns } from '@/lib/ipo-detail/blank-label';
import { blankReasons, BLANK_FIELDS, type BlankFieldKey, type BlankReason, type BlankReasons } from '@/lib/ipo-detail/blank-reason';
import staged from '../../../scraper/src/config/stated-absence-reasons.json';
import { rereadSinceFor, versionAtLeast } from '../../../scraper/src/services/extractor-version-floors';

const STATED_ABSENCE: ReadonlySet<string> = new Set(staged.reasons.map((r) => r.reason));

/** Stated reasons that mean there is nothing to state, rather than something left out. */
const NOTHING_TO_STATE: ReadonlySet<string> = new Set(staged.reasons.flatMap((r) => ('nothingToState' in r ? [r.reason] : [])));

const OFFER_TERMS: ReadonlySet<string> = new Set(['PRICE_BAND_AD', 'RHP', 'PROSPECTUS']);

const FINAL_DOCUMENTS: ReadonlySet<string> = new Set(['RHP', 'PROSPECTUS']);

/** Stored `table.column` -> the page fields it feeds; a column that is itself a field needs no entry. */
const FEEDS: Readonly<Record<string, readonly BlankFieldKey[]>> = {
  'ipos.priceRangeMin': ['ipos.priceRangeMax', 'ipos.minInvestment', 'ipos.marketCap'],
  'ipos.priceRangeMax': ['ipos.priceRangeMax', 'ipos.minInvestment', 'ipos.marketCap'],
  'ipos.lotSize': ['ipos.lotSize', 'ipos.minInvestment'],
  'ipos.listingExchange': ['ipos.listingExchanges'],
  'ipo_details.leadManagers': ['ipos.leadManagers'],
  'peer_companies.companyName': ['peers'],
  'promoters.name': ['promoters', 'promoterHolding'],
  'ipo_risk_factors.heading': ['riskFactors'],
  'financial_data.preIpoEps': ['financial_data.eps'],
  'financial_data.postIpoEps': ['financial_data.eps'],
  'financial_data.promoterHoldingPreIssue': ['promoterHolding'],
  'financial_data.promoterHoldingPostIssue': ['promoterHolding'],
  'listing_performance.listingPrice': ['listingPrice'],
};

const fieldsFor = (column: string): readonly BlankFieldKey[] =>
  FEEDS[column] ?? (column in BLANK_FIELDS ? [column as BlankFieldKey] : []);

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());

export interface EvidenceRows {
  /** Unresolved field_extraction_failures, newest first. */
  failures: ReadonlyArray<{ tableName: string; fieldName: string; ruleId: string; documentId: string | null; cause: string }>;
  documents: ReadonlyArray<{ id: string; type: string; extractionStatus?: string | null; isActive?: boolean | null }>;
  /** document_fetch_state: the reader version that last read each document. */
  reads: ReadonlyArray<{ documentId: string | null; extractorVersion: string | null }>;
  plan: ReadonlyArray<{ tableName: string; fieldName: string; state: string; answers: unknown }>;
}

export function blankEvidence(rows: EvidenceRows) {
  const statedAbsent = new Set<string>();
  const valueNotApplicable = new Set<string>();
  const unconfirmed = new Set<string>();
  const filingDisagrees = new Map<string, number>();
  const usable = rows.documents.filter(
    (d) => FINAL_DOCUMENTS.has(d.type) && d.extractionStatus === 'COMPLETED' && d.isActive !== false
  );
  const hasProspectus = usable.some((d) => d.type === 'PROSPECTUS');
  const readByCurrentReader = (documentId: string | null): boolean => {
    const doc = usable.find((d) => d.id === documentId);
    if (!doc || (hasProspectus && doc.type !== 'PROSPECTUS')) return false;
    return rows.reads.some((r) => r.documentId === doc.id && versionAtLeast(r.extractorVersion, rereadSinceFor(doc.type)));
  };

  const seen = new Set<string>();
  for (const f of rows.failures) {
    const column = `${f.tableName}.${f.fieldName}`;
    if (seen.has(column)) continue;
    seen.add(column);
    const differs = column === 'ipos.objectives' ? /: objects_figures_differ_between_pages \(page (\d+)\)$/.exec(f.cause) : null;
    if (differs && readByCurrentReader(f.documentId)) {
      filingDisagrees.set('ipos.objectives', Number(differs[1]));
      continue;
    }
    if (refusedColumns([f]).size > 0) {
      for (const k of fieldsFor(column)) unconfirmed.add(k);
      continue;
    }
    // The persister writes `<docType> <extractor field>: <reason>`.
    const reason = f.cause.slice(f.cause.indexOf(': ') + 2);
    if (!STATED_ABSENCE.has(reason) || !readByCurrentReader(f.documentId)) continue;
    const target = NOTHING_TO_STATE.has(reason) ? valueNotApplicable : statedAbsent;
    for (const k of fieldsFor(column)) target.add(k);
  }

  for (const p of rows.plan) {
    const answered =
      p.state === 'SUPPLIED' ||
      (Array.isArray(p.answers) && p.answers.some((a) => (a as { outcome?: string } | null)?.outcome === 'SUPPLIED'));
    if (answered) for (const k of fieldsFor(`${p.tableName}.${camel(p.fieldName)}`)) unconfirmed.add(k);
  }
  const refused = new Set<string>();
  for (const f of rows.failures) {
    if (refusedColumns([f]).size > 0) for (const k of fieldsFor(`${f.tableName}.${f.fieldName}`)) if (unconfirmed.has(k)) refused.add(k);
  }
  return { statedAbsent, valueNotApplicable, unconfirmed, refused, filingDisagrees };
}

const POST_HOLDING = 'promoter_group_holding_post_pct';

/**
 * Why the promoter holding after the issue is blank: only what the stored answers of the current reader, or the
 * documents on file, prove. A figure the reader found but we have not saved gets no reason.
 */
export function holdingAfterReason(i: {
  status: string;
  /** The IPO's pre-issue figure is shown. */
  hasPre: boolean;
  documents: EvidenceRows['documents'];
  states: ReadonlyArray<{ documentId: string; readerVersion: string; answers: Record<string, { s: string; r?: string }> }>;
  failures: EvidenceRows['failures'];
}): BlankReason | undefined {
  if (i.failures.some((f) => f.fieldName === 'promoterHoldingPostIssue' && refusedColumns([f]).size > 0)) return undefined;
  const active = i.documents.filter((d) => d.isActive !== false);
  const answersFor = (d: EvidenceRows['documents'][number]) =>
    i.states
      .filter((s) => s.documentId === d.id && versionAtLeast(s.readerVersion, rereadSinceFor(d.type)))
      .flatMap((s) => (s.answers[POST_HOLDING] ? [s.answers[POST_HOLDING]!] : []));
  // Any document that gave a figure, a draft included, makes this a figure we found and have not saved.
  if (active.some((d) => answersFor(d).some((a) => a.s === 'VALUE'))) return undefined;
  const offer = active.filter((d) => FINAL_DOCUMENTS.has(d.type));
  // A draft can print the figure before the issue, so with one on file and that figure blank this explains neither.
  if (offer.length === 0) return i.hasPre || !active.some((d) => d.type === 'DRHP') ? 'NO_OFFER_DOCUMENT' : undefined;
  const latestType = offer.some((d) => d.type === 'PROSPECTUS') ? 'PROSPECTUS' : 'RHP';
  const latest = offer.filter((d) => d.type === latestType).map((d) => answersFor(d)[0]);
  const [first] = latest;
  if (!first?.r || !latest.every((a) => a?.s === 'STATED_NOT_PRINTED' && a.r === first.r)) return undefined;
  if (NOTHING_TO_STATE.has(first.r) || first.r === 'promoters_issuer_states_no_identifiable_promoter') return 'NOT_APPLICABLE';
  if (first.r !== 'post_issue_holding_awaits_price' || latestType !== 'RHP' || !i.hasPre) return undefined;
  if (i.status === 'UPCOMING' || i.status === 'OPEN') return 'AWAITS_FINAL_PRICE';
  if (i.status === 'CLOSED') return 'AWAITS_FINAL_PROSPECTUS';
  // A listed company has filed its final prospectus; we do not hold it. A postponed issue has none coming.
  return i.status === 'LISTED' ? 'NO_FINAL_PROSPECTUS' : undefined;
}

/**
 * A wholly fresh issue has no offer for sale, and a wholly offered one no fresh issue. A zero a source
 * gave is the same answer (an SME's fresh leg leaves out the market maker portion, so it is not whole).
 */
export function valueRules(i: {
  issueSize: number | null;
  fresh: number | null;
  ofs: number | null;
  /** The legs whose stored zero came from a source. */
  sourcedZero?: ReadonlySet<string>;
}): Set<BlankFieldKey> {
  if (i.ofs === 0 && i.fresh && i.sourcedZero?.has('ofsIssue')) return new Set(['ipo_details.ofsIssue', 'sellingShareholders']);
  if (i.fresh === 0 && i.ofs && i.sourcedZero?.has('freshIssue')) return new Set(['ipo_details.freshIssue']);
  const whole = (leg: number | null) => !!leg && !!i.issueSize && Math.abs(leg - i.issueSize) / i.issueSize <= 0.005;
  if (whole(i.fresh) && !i.ofs) return new Set(['ipo_details.ofsIssue', 'sellingShareholders']);
  if (whole(i.ofs) && !i.fresh) return new Set(['ipo_details.freshIssue']);
  return new Set();
}

const EXCHANGES: ReadonlySet<string> = new Set(['NSE', 'BSE']);

/**
 * A fixed-price issue has no anchor round. Said only when an exchange gave the type and nothing casts
 * doubt on it: no exchange says otherwise and the stored prices are not a band.
 */
export function fixedPriceByExchange(i: {
  issueType: string | null;
  priceMin: number | null;
  priceMax: number | null;
  provenance: { source: string; witnesses: unknown } | null;
}): boolean {
  if (i.issueType !== 'FIXED_PRICE' || !i.provenance) return false;
  if (i.priceMin !== null && i.priceMax !== null && i.priceMin !== i.priceMax) return false;
  const witnesses = (Array.isArray(i.provenance.witnesses) ? i.provenance.witnesses : []) as Array<{ source?: string; value?: unknown } | null>;
  const answers = witnesses.filter((w) => w && EXCHANGES.has(String(w.source)) && w.value !== null && w.value !== undefined);
  if (answers.some((w) => !String(w?.value).includes('FIXED_PRICE'))) return false;
  return EXCHANGES.has(i.provenance.source) || answers.length > 0;
}

export function typeNotApplicableFields(ipo: ApplicabilityIpo): Set<string> {
  const out = new Set<string>(
    notApplicableFieldKeys(ipo).flatMap((k) => {
      const [table, column] = k.split('.');
      return fieldsFor(`${table}.${camel(column)}`).filter((f) => f === `${table}.${camel(column)}`);
    })
  );
  if (ipo.segment === 'SME') out.add('ipo_details.employeeDiscount');
  else {
    out.add('ipo_details.marketMakerName');
    out.add('ipo_details.marketMakerShares');
  }
  return out;
}

type Row = Record<string, unknown>;

export interface BlankIpo extends ApplicabilityIpo {
  id: string;
  status: string;
  ipoDetails?: object | null;
  documents?: ReadonlyArray<object> | null;
  subscriptions?: ReadonlyArray<unknown> | null;
  listingPerformance?: object | null;
  anchorInvestor?: object | null;
  peerCompanies?: ReadonlyArray<unknown> | null;
}

const filled = (v: unknown): boolean =>
  v !== null && v !== undefined && v !== '' && v !== 0 && !(Array.isArray(v) && v.length === 0);

/**
 * @param ipo the row with its relations, as the page and the API load it
 * @param served the financial figures actually printed, after every publishing gate
 */
export async function loadBlankReasons(
  ipo: BlankIpo,
  served: {
    financialData: object | null | undefined;
    statements: ReadonlyArray<unknown>;
    listingNotConfirmed?: boolean;
    /** The figure the valuation card computes at read time; it is in no stored row. */
    priceToBook?: unknown;
  }
): Promise<BlankReasons> {
  const redis = getRedisClient();
  let evidenceUnread = false;
  const or = async <T,>(what: string, load: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await load();
    } catch (error) {
      const cause = (error as { cause?: { message?: string; code?: string } }).cause;
      logger.warn({ ipoId: ipo.id, what, error: (error as Error).message, cause: cause?.message, code: cause?.code }, 'blank reasons: read failed');
      if (fallback !== unknown) evidenceUnread = true;
      return fallback;
    }
  };
  // A list that cannot be read counts as present: no claim is made about it. Unread evidence
  // leaves every blank UNCONFIRMED.
  const unknown: unknown[] = [null];
  const [failures, reads, plan, promoters, risks, intermediaries, sellers, detailSources] = await Promise.all([
    or<EvidenceRows['failures']>(
      'failures',
      async () => db.select().from(fieldExtractionFailures)
        .where(and(eq(fieldExtractionFailures.ipoId, ipo.id), isNull(fieldExtractionFailures.resolvedAt)))
        .orderBy(desc(fieldExtractionFailures.occurredAt)),
      []
    ),
    or<EvidenceRows['reads']>(
      'reader versions',
      async () => db.select({ documentId: documentFetchState.documentId, extractorVersion: documentFetchState.extractorVersion })
        .from(documentFetchState).where(eq(documentFetchState.ipoId, ipo.id)),
      []
    ),
    or<EvidenceRows['plan']>(
      'field plan',
      async () => db.select({ tableName: ipoFieldPlan.tableName, fieldName: ipoFieldPlan.fieldName, state: ipoFieldPlan.state, answers: ipoFieldPlan.answers })
        .from(ipoFieldPlan).where(eq(ipoFieldPlan.ipoId, ipo.id)),
      []
    ),
    or<unknown[]>('promoters', () => new PromotersRepository(db, redis).listPromotersByIpo(ipo.id), unknown),
    or<unknown[]>('risk factors', () => new IpoRiskFactorsRepository(db, redis).listByIpo(ipo.id), unknown),
    or<unknown[]>('intermediaries', () => new IpoIntermediariesRepository(db, redis).listByIpo(ipo.id), unknown),
    or<unknown[]>('selling shareholders', () => new SellingShareholderRepository(db, redis).listByIpo(ipo.id).then((s) => [...sellersShown(ipo.segment, s).rows]), unknown),
    or<Array<{ fieldName: string; source: string; witnesses: unknown }>>(
      'field sources',
      async () =>
        db.select({ fieldName: fieldSources.fieldName, source: fieldSources.source, witnesses: fieldSources.witnesses })
          .from(fieldSources)
          .where(and(eq(fieldSources.ipoId, ipo.id), eq(fieldSources.tableName, 'ipo_details'))),
      []
    ),
  ]);

  const row = ipo as unknown as Row;
  const d = (ipo.ipoDetails ?? {}) as Row;
  const f = (served.financialData ?? {}) as Row;
  const statements = served.statements as Parameters<typeof statedReturns>[0];
  const stated = statedReturns(statements);
  const registrar = row.registrar ?? (row.registrarRelation as Row | null)?.name;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const price = row.priceRangeMax ?? row.priceRangeMin;
  // The yearly tables print these from the statement rows, so a blank stored column is not a blank page.
  const printed = (...columns: string[]) =>
    (served.statements as ReadonlyArray<Row>).some((r) => columns.some((c) => filled(r[c])));

  const has: Record<BlankFieldKey, boolean> = {
    'ipos.priceRangeMax': filled(price),
    'ipos.lotSize': filled(row.lotSize),
    'ipos.minInvestment': filled(row.lotSize) && filled(price),
    'ipos.issueSize': filled(row.issueSize),
    'ipos.marketCap': filled(f.marketCap),
    'ipos.faceValue': filled(row.faceValue),
    'ipos.openDate': filled(row.openDate),
    'ipos.closeDate': filled(row.closeDate),
    'ipos.allotmentDate': filled(row.allotmentDate ?? d.basisOfAllotmentDate),
    'ipo_details.initiationOfRefundsDate': filled(d.initiationOfRefundsDate),
    'ipo_details.creditOfSharesDate': filled(d.creditOfSharesDate),
    'ipos.listingDate': filled(row.listingDate),
    // The page states SEBI's cut-off when none is stored.
    'ipo_details.upiCutoffTime':
      filled(d.upiCutoffTime) ||
      computedUpiCutoff({
        offeringType: (row.offeringType as string | null) ?? null,
        openDate: row.openDate ? String(row.openDate) : null,
        closeDate: row.closeDate ? String(row.closeDate) : null,
        stored: null,
      }) !== null,
    'ipos.listingExchanges': filled(row.listingExchanges),
    'ipos.isin': filled(row.isin),
    'ipo_details.issueType': filled(d.issueType),
    'ipo_details.freshIssue': filled(num(d.freshIssue)),
    'ipo_details.ofsIssue': filled(num(d.ofsIssue)),
    'ipo_details.employeeDiscount': filled(num(d.employeeDiscount)),
    // A block the page does not print is blank to the reader, whatever is stored.
    'ipo_details.sharesPreIssue': switchOn('ENABLE_IPO_SHARE_COUNTS') && filled(d.sharesPreIssue),
    'ipo_details.sharesPostIssue': switchOn('ENABLE_IPO_SHARE_COUNTS') && filled(d.sharesPostIssue),
    'ipo_details.marketMakerName': filled(d.marketMakerName),
    'ipo_details.marketMakerShares': filled(d.marketMakerShares),
    'ipos.companyDescription': filled(row.companyDescription),
    'ipo_details.competitiveStrengths': switchOn('ENABLE_IPO_STRENGTHS') && filled(d.competitiveStrengths),
    reservation:
      [d.qibSharesOffered, d.niiSharesOffered, d.retailSharesOffered, d.employeeSharesOffered, d.anchorSharesOffered].some(filled) ||
      filled(Object.values((d.allocationPct as Row | null) ?? {}).filter(filled)),
    anchor: Boolean(ipo.anchorInvestor),
    subscription: filled(ipo.subscriptions),
    listingPrice: !served.listingNotConfirmed && filled((ipo.listingPerformance as Row | null | undefined)?.listingPrice),
    sellingShareholders: switchOn('ENABLE_IPO_SELLING_SHAREHOLDERS') && sellers.length > 0,
    financials: hasFinancialsContent(
      served.financialData as Parameters<typeof hasFinancialsContent>[0],
      statements as unknown as Parameters<typeof hasFinancialsContent>[1],
      num(row.priceRangeMax)
    ),
    'financial_data.eps': filled(f.preIpoEps) || filled(f.postIpoEps) || printed('epsBasic', 'epsDiluted'),
    'financial_data.peRatio': filled(f.peRatio),
    'financial_data.roe': filled(stated?.roe ?? f.roe) || printed('roe', 'ronw'),
    'financial_data.roce': filled(f.roce) || printed('roce'),
    'financial_data.debtToEquity': filled(f.debtToEquity) || printed('debtToEquity'),
    'financial_data.priceToBook': filled(served.priceToBook ?? f.priceToBook),
    'ipos.objectives': filled(row.objectives),
    promoterHolding: filled(f.promoterHoldingPreIssue) && filled(f.promoterHoldingPostIssue),
    promoters: promoters.length > 0,
    riskFactors: risks.length > 0,
    peers: filled(ipo.peerCompanies),
    'ipos.registrar': filled(registrar),
    'ipos.leadManagers': filled(d.leadManagers) || filled(row.leadManagers) || intermediaries.length > 0,
    'ipo_details.companyAddress': filled(d.companyAddress),
    'ipo_details.companyPhone': filled(d.companyPhone),
    'ipo_details.companyEmail': filled(d.companyEmail),
  };

  const evidence = blankEvidence({
    failures,
    reads,
    plan,
    documents: (ipo.documents ?? []) as unknown as EvidenceRows['documents'],
  });
  // A stored fresh issue contradicts an "offer for sale only" read.
  if ((num(d.freshIssue) ?? 0) > 0) evidence.valueNotApplicable.delete('ipos.objectives');
  const sourcedZero = new Set(
    ['freshIssue', 'ofsIssue'].filter(
      (leg) =>
        num(d[leg]) === 0 &&
        (detailSources.some((r) => r.fieldName === leg) ||
          plan.some((p) => p.tableName === 'ipo_details' && camel(p.fieldName) === leg && p.state === 'SUPPLIED'))
    )
  );
  for (const k of valueRules({ issueSize: num(row.issueSize), fresh: num(d.freshIssue), ofs: num(d.ofsIssue), sourcedZero })) {
    evidence.valueNotApplicable.add(k);
    // The stored zero (or the other leg) is the answer, so a supplied plan row is no doubt; a refusal still is.
    if (!evidence.refused.has(k)) evidence.unconfirmed.delete(k);
  }
  if (
    fixedPriceByExchange({
      issueType: (d.issueType as string | null) ?? null,
      priceMin: num(row.priceRangeMin),
      priceMax: num(row.priceRangeMax),
      provenance: detailSources.find((r) => r.fieldName === 'issueType') ?? null,
    })
  ) {
    evidence.valueNotApplicable.add('anchor');
  }
  const holdingStates =
    has.promoterHolding || filled(f.promoterHoldingPostIssue)
      ? []
      : await or<Parameters<typeof holdingAfterReason>[0]['states']>(
          'reader answers',
          async () => {
            const ids = ((ipo.documents ?? []) as Row[]).map((doc) => String(doc.id));
            return ids.length === 0
              ? []
              : ((await db.select({ documentId: documentFieldStates.documentId, readerVersion: documentFieldStates.readerVersion, answers: documentFieldStates.answers })
                  .from(documentFieldStates).where(inArray(documentFieldStates.documentId, ids))) as Parameters<typeof holdingAfterReason>[0]['states']);
          },
          []
        );
  const day = (v: unknown): string | null => (v ? String(v instanceof Date ? istDayIso(v) : v).slice(0, 10) : null);
  if (evidenceUnread) for (const k of Object.keys(has)) evidence.unconfirmed.add(k);
  const offerTermsFiled = (ipo.documents ?? []).some((doc) => OFFER_TERMS.has(String((doc as Row).type)));
  const reasons = blankReasons(has, {
    status: ipo.status,
    openDate: day(row.openDate),
    listingDate: day(row.listingDate),
    todayIst: istDayIso(new Date()),
    offerTermsFiled,
    typeNotApplicable: typeNotApplicableFields(ipo),
    ...evidence,
    holdingAfter:
      evidenceUnread || filled(f.promoterHoldingPostIssue)
        ? undefined
        : holdingAfterReason({
            status: ipo.status,
            hasPre: filled(f.promoterHoldingPreIssue),
            documents: (ipo.documents ?? []) as unknown as EvidenceRows['documents'],
            states: holdingStates,
            failures,
          }),
  });
  if (reasons.promoterHolding && filled(f.promoterHoldingPreIssue)) reasons.onlyAfterIssue = true;
  return reasons;
}
