/**
 * The field-plan walk step of scripts/ci/live-value-check.py, run inside one side's checkout
 * (copied to scraper/scripts/ there, so it imports that commit's own code).
 *
 * Only the DOC fetcher is registered: NSE, BSE and Chittorgarh answer from the network, so the check
 * does not run them and says so. Every planned field of one IPO is asked and written through the real
 * walk and the real writer, on the local scratch database only.
 */
process.env.CONSOLIDATION_PERCENTAGE = '100';

const ipoId = process.argv[2];
const target = URL.canParse(process.env.DATABASE_URL ?? '') ? new URL(process.env.DATABASE_URL as string) : null;
const database = target?.pathname.slice(1) ?? '';
const host = target?.hostname ?? '';
if (!ipoId || !database.startsWith('lvcheck_') || !['localhost', '127.0.0.1'].includes(host)) {
  console.error(`refused: needs an IPO id and a local lvcheck_ database, got ${host}/${database}`);
  process.exit(2);
}

async function main(): Promise<void> {
  const { db, getRedisClient, IPORepository } = await import('@ipodhan/shared');
  const { IpoFieldPlanRepository } = await import('@ipodhan/shared/repositories/ipo-field-plan-repository');
  const schema = await import('@ipodhan/shared/db/schema');
  const { eq } = await import('drizzle-orm');
  const deps = await import('../src/services/field-plan-walk-deps.js');
  const { walkFieldPlanForIPO } = await import('../src/services/field-plan-walk.js');
  const { plantFieldPlanForIpo } = await import('../src/services/field-plan-planting.js');

  const redis = getRedisClient();
  const fieldPlanRepository = new IpoFieldPlanRepository(db, redis);
  const [ipo] = await db
    .select({ id: schema.ipos.id, segment: schema.ipos.segment, listingExchanges: schema.ipos.listingExchanges })
    .from(schema.ipos)
    .where(eq(schema.ipos.id, ipoId));
  if (!ipo) throw new Error(`IPO ${ipoId} not found`);
  const planted = await plantFieldPlanForIpo(ipo as never, { fieldPlanRepository } as never);

  const walked = await walkFieldPlanForIPO(
    ipoId,
    {
      fieldPlanRepository: fieldPlanRepository as never,
      orchestrator: deps.buildFieldPlanWalkOrchestrator(),
      sourceFetchers: { DOC: deps.buildFieldPlanWalkFetchers().DOC },
      ipoRepository: new IPORepository(db, redis),
      ...deps.buildFieldPlanWalkReopenDeps(),
    },
    { deadlineMs: Date.now() + 10 * 60_000, now: () => Date.now() }
  );

  const problem =
    planted.rowsGenerated === 0 ? 'no field planned' :
    walked.stoppedReason !== 'NO_DUE_FIELDS' ? `stopped early: ${walked.stoppedReason}` :
    walked.outcomesFailed > 0 ? `${walked.outcomesFailed} field outcomes failed to record` :
    walked.fieldsAttempted === 0 ? 'no field attempted' : null;
  console.log(`LVC_WALK attempted=${walked.fieldsAttempted} supplied=${walked.fieldsSupplied} planned=${planted.rowsGenerated}`);
  if (problem) throw new Error(problem);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(`walk failed: ${e?.message ?? e} ${e?.cause?.message ?? ''}`);
    process.exit(1);
  });
