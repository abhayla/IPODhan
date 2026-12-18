// E-wf-reconcile-stale-check: the closed-row reconcile runs once a day, but its only record was a Redis stamp that
// no nightly check could read. The scraper now writes one scraper_steps row per attempt (ok or failed); this check
// reads the newest ok row. The 26 h is a day plus slack for the 3 h retry gap (scraper CLOSED_ROW_RECONCILE_MIN_GAP_SECONDS).
// Same step name as CLOSED_ROW_RECONCILE_LEDGER_STEP in scraper/src/scheduler/closed-row-reconcile.ts (the self-test keeps them equal).
export const RECONCILE_LEDGER_STEP = 'closedRowReconcile';
export const RECONCILE_STALE_AFTER_HOURS = 26;

export const RECONCILE_LEDGER_SQL = `SELECT
    max(created_at) FILTER (WHERE status = 'ok') AS last_ok,
    max(created_at) AS last_attempt,
    count(*) FILTER (WHERE status = 'failed' AND created_at > coalesce((SELECT max(created_at) FROM scraper_steps WHERE step = '${RECONCILE_LEDGER_STEP}' AND status = 'ok'), 'epoch'::timestamp))::int AS failed_since_ok,
    (extract(epoch FROM (now() - max(created_at) FILTER (WHERE status = 'ok'))) / 3600)::float AS ok_age_hours
  FROM scraper_steps WHERE step = '${RECONCILE_LEDGER_STEP}'`;

/** `q(sql)` returns rows. FAIL names the step, the last ok time and the failed attempts since; never a bare count. */
export async function evaluateClosedRowReconcileFreshness(q, tableExists) {
  if (!(await tableExists('scraper_steps'))) {
    return { status: 'UNVERIFIABLE', detail: 'scraper_steps table not present: the audit is blind to the closed-row reconcile, not green' };
  }
  const row = (await q(RECONCILE_LEDGER_SQL))[0] ?? {};
  if (!row.last_attempt) {
    return { status: 'PASS', detail: `no ${RECONCILE_LEDGER_STEP} ledger row on this slot yet (reconcile flag off, or the ledger is not deployed): nothing can be stale` };
  }
  const age = row.ok_age_hours == null ? null : Number(row.ok_age_hours);
  if (age !== null && age <= RECONCILE_STALE_AFTER_HOURS) {
    return { status: 'PASS', detail: `last ok ${age.toFixed(1)} h ago (limit ${RECONCILE_STALE_AFTER_HOURS} h)` };
  }
  const when = row.last_ok ? `last ok ${new Date(row.last_ok).toISOString()} (${age.toFixed(1)} h ago)` : 'no ok attempt on record';
  return {
    status: 'FAIL',
    detail: `closed-row reconcile (scraper_steps.step=${RECONCILE_LEDGER_STEP}): ${when}, limit ${RECONCILE_STALE_AFTER_HOURS} h; ${row.failed_since_ok ?? 0} failed attempt(s) since; last attempt ${new Date(row.last_attempt).toISOString()}; read reasons: SELECT reason FROM scraper_steps WHERE step='${RECONCILE_LEDGER_STEP}' ORDER BY created_at DESC LIMIT 5`,
  };
}
