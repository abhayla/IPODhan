// READ-ONLY reading of what the scheduled scraper jobs really did (tracker rows W1-01, W1-03).
//   node run-records-reading.mjs db    run ledger (scraper_steps), closed-IPO job outcomes (closed_ipo_resourcing)
//                                      and the early Chittorgarh page recorder (identity_observations EARLY_ROW / EARLY_BIND).
//                                      One READ ONLY transaction, rolled back. Env: DATABASE_URL, EXPECT_DB, PG_FROM, DAYS.
//   node run-records-reading.mjs log   reads wake-log lines on stdin and prints them by IST day and job. Env: DAYS.
// Only selected fields are printed. Lines that carry a GMP value are dropped (OD-172).
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;
// The job can only be read off a start, skip, signal or ceiling line; "complete" and "failed" carry just the elapsed seconds.
const MATCH_SLACK_S = 8;
const DATA_SLOTS_IST = ['00:00', '08:00', '14:00'];
const GUARD_COUNTERS = ['one_day_window_refused', 'website_close_before_stored_open', 'website_status_ahead_of_dates'];

export const cut = (v, n = 200) => {
  const s = String(v ?? '')
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'/]*@/gi, '***@')
    .replace(/\s+/g, ' ');
  return s.length > n ? `${s.slice(0, n)}...` : s;
};
export const istDay = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
export const istTime = (ms) => new Date(ms + IST_MS).toISOString().slice(11, 16);
const istStamp = (ms) => `${istDay(ms)} ${istTime(ms)}`;

export function parseDays(value) {
  const days = Number(value ?? 7);
  if (!Number.isInteger(days) || days < 1 || days > 14) throw new Error('REFUSED: days must be a whole number from 1 to 14');
  return days;
}

/** Start of the IST day `days - 1` days before today, in UTC milliseconds. */
export function sinceMs(days, now) {
  return Math.floor((now + IST_MS) / DAY_MS) * DAY_MS - (days - 1) * DAY_MS - IST_MS;
}

export function createLogSummary(since) {
  const starts = [];
  const ends = [];
  const skips = [];
  const opening = [];
  const closed = [];
  const counted = new Map();
  const finalItems = new Map();
  const guards = new Map();
  const kpi = [];
  let first = null;
  let last = null;
  let read = 0;

  const count = (topic, ms) => {
    const key = `${istDay(ms)} ${topic}`;
    const row = counted.get(key) ?? { n: 0, first: ms, last: ms };
    row.n += 1;
    row.first = Math.min(row.first, ms);
    row.last = Math.max(row.last, ms);
    counted.set(key, row);
  };

  function add(line) {
    if (/gmp/i.test(line)) return;
    const shell = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) scraper-wake: (wake-[a-z]+): (.*)$/.exec(line);
    let ms;
    let json = null;
    if (shell) ms = Date.parse(shell[1]);
    else if (line.startsWith('{')) {
      try {
        json = JSON.parse(line);
      } catch {
        return;
      }
      ms = Date.parse(json.time);
    } else return;
    if (!Number.isFinite(ms) || ms < since) return;
    read += 1;
    first = first === null ? ms : Math.min(first, ms);
    last = last === null ? ms : Math.max(last, ms);

    if (shell) {
      const [, , kind, rest] = shell;
      const job = /job=([a-z]+)/.exec(rest)?.[1] ?? null;
      if (kind === 'wake-starting') starts.push({ ms, job, end: null, how: 'no end line' });
      else if (kind === 'wake-skipped') skips.push({ ms, job });
      else if (['wake-complete', 'wake-failed', 'wake-interrupted', 'ceiling-tripped'].includes(kind)) {
        const elapsed = Number(/elapsed=(\d+)s/.exec(rest)?.[1]);
        if (Number.isFinite(elapsed)) ends.push({ ms, job, elapsed, how: kind.replace('wake-', '') });
      }
      return;
    }

    if (GUARD_COUNTERS.includes(json.counter)) {
      count(`counter ${json.counter}`, ms);
      const what = {
        ipoId: json.ipoId, slug: json.slug, source: json.source, from: json.from, to: json.to, incoming: json.incoming,
        refusedClose: json.refusedClose, storedOpen: json.storedOpen, openDate: json.openDate, closeDate: json.closeDate,
      };
      guards.set(`${json.counter} ${JSON.stringify(what)}`, ms);
      return;
    }
    const msg = String(json.msg ?? '');
    if (/opening-day check/i.test(msg)) {
      opening.push({
        ms,
        msg,
        openingToday: (json.openingToday ?? []).map((r) => `${r.companyName} (${r.status})`),
        written: (json.written ?? []).map((w) => `${w.source} ${w.companyName}: ${w.outcome}`),
        failures: json.failures ?? [],
        error: json.error,
      });
    } else if (msg === 'kpi period fill complete') {
      kpi.push({ ms, json });
    } else if (/^closed-IPO (job|plan)/.test(msg)) {
      if (/plan-then-walk complete/.test(msg)) count('closed: one IPO walked', ms);
      else closed.push({ ms, msg, detail: { ...json, level: undefined, time: undefined, pid: undefined, hostname: undefined, msg: undefined } });
    } else if (msg.startsWith('Final-subscription pass')) {
      count('final-subscription pass', ms);
      for (const item of json.items ?? []) {
        const key = JSON.stringify(item);
        const row = finalItems.get(key) ?? { n: 0, first: ms, last: ms };
        row.n += 1;
        row.last = ms;
        finalItems.set(key, row);
      }
    } else if (msg.startsWith('Listing day prices')) count(`listing day prices: ${cut(msg.replace(/\d+/g, '#'), 90)}`, ms);
    else if (msg.startsWith('post-listing price')) count(`post-listing price outcome=${json.outcome ?? json.reason ?? 'other'}`, ms);
  }

  function matchEnds() {
    const open = [...starts].sort((a, b) => a.ms - b.ms);
    for (const e of [...ends].sort((a, b) => a.ms - b.ms)) {
      const want = e.ms - e.elapsed * 1000;
      let best = null;
      for (const s of open) {
        if (s.end !== null || (e.job && s.job !== e.job)) continue;
        const gap = Math.abs(s.ms - want);
        if (gap <= MATCH_SLACK_S * 1000 && (!best || gap < Math.abs(best.ms - want))) best = s;
      }
      if (best) {
        best.end = e.ms;
        best.how = e.how;
      }
    }
  }

  function report() {
    matchEnds();
    const out = [];
    out.push(`LOG_COVERAGE since=${istStamp(since)} IST, matching lines=${read}, first=${first === null ? 'none' : istStamp(first)}, last=${last === null ? 'none' : istStamp(last)}`);
    const days = [];
    if (last !== null) for (let ms = since; istDay(ms) <= istDay(last); ms += DAY_MS) days.push(istDay(ms));

    out.push('== WAKES per IST day and job');
    for (const day of days) {
      const jobs = [...new Set([...starts, ...skips].filter((w) => istDay(w.ms) === day).map((w) => w.job))].sort();
      if (!jobs.length) out.push(`WAKE ${day} no wake line read`);
      for (const job of jobs) {
        const s = starts.filter((w) => w.job === job && istDay(w.ms) === day);
        const k = skips.filter((w) => w.job === job && istDay(w.ms) === day);
        const n = (how) => s.filter((w) => w.how === how).length;
        const times = ['opening', 'closed'].includes(job) ? ` at=${s.map((w) => `${istTime(w.ms)}(${w.how})`).join(',') || '-'}` : '';
        const skipped = k.length ? ` skipped_at=${k.map((w) => istTime(w.ms)).join(',')}` : '';
        out.push(`WAKE ${day} job=${job} started=${s.length} complete=${n('complete')} failed=${n('failed')} interrupted=${n('interrupted')} ceiling=${n('ceiling-tripped')} no_end=${n('no end line')} skipped_on_lock=${k.length}${skipped}${times}`);
      }
    }

    out.push('== DATA JOB slot runs (started within 29 min after the slot) and data job running at 09:45 IST');
    const data = starts.filter((w) => w.job === 'data');
    const span = (w) => `${istTime(w.ms)}-${w.end === null ? '?' : istTime(w.end)} ${w.how}`;
    for (const day of days) {
      const slots = DATA_SLOTS_IST.map((slot) => {
        const at = Date.parse(`${day}T${slot}:00Z`) - IST_MS;
        const run = data.find((w) => w.ms >= at && w.ms < at + 29 * 60_000);
        const skip = skips.some((w) => w.job === 'data' && w.ms >= at && w.ms < at + 29 * 60_000);
        return `${slot}=${run ? span(run) : skip ? 'skipped on lock' : 'no line'}`;
      });
      const at = Date.parse(`${day}T09:45:00Z`) - IST_MS;
      const running = data.find((w) => w.ms <= at && w.end !== null && w.end >= at);
      const unknown = data.find((w) => w.ms <= at && w.ms > at - 3 * 3_600_000 && w.end === null);
      const anyData = data.some((w) => istDay(w.ms) === day);
      const verdict = running ? `YES (${span(running)})` : unknown ? `UNKNOWN (${istTime(unknown.ms)} run has no end line)` : anyData ? 'no' : 'no data-job line';
      out.push(`DATA ${day} ${slots.join('; ')}; running_at_0945=${verdict}`);
    }

    out.push('== OPENING-DAY CHECK lines');
    for (const day of days) if (!opening.some((o) => istDay(o.ms) === day)) out.push(`OPENING ${day} no line`);
    for (const o of opening) {
      const extra = [
        o.openingToday.length ? `opening_today=[${o.openingToday.join('; ')}]` : '',
        o.written.length ? `written=[${o.written.join('; ')}]` : '',
        o.failures.length ? `failures=${JSON.stringify(o.failures)}` : '',
        o.error ? `error=${o.error}` : '',
      ].filter(Boolean).join(' ');
      out.push(`OPENING ${istStamp(o.ms)} ${cut(o.msg, 160)}${extra ? ` ${cut(extra, 700)}` : ''}`);
    }

    out.push('== KPI PERIOD FILL runs (newest last)');
    for (const { ms, json: k } of kpi.slice(-20)) {
      const failed = k.failed ?? [];
      out.push(`KPI_FILL ${istStamp(ms)} candidates=${k.candidates} read=${k.read} stamped=${k.stamped} replaced=${(k.replaced ?? []).length} unproven=${k.unproven} failed=${failed.length} deferred=${k.deferred} systemic=${k.systemicFailure}${failed.length ? ` failures=${cut(JSON.stringify(failed), 400)}` : ''}`);
    }

    out.push('== CLOSED-IPO JOB lines');
    const closedSeen = new Map();
    for (const c of closed) {
      const key = `${istDay(c.ms)} ${cut(c.msg, 90)}`;
      const row = closedSeen.get(key) ?? { n: 0, c };
      row.n += 1;
      row.c = c;
      closedSeen.set(key, row);
    }
    for (const { n, c } of closedSeen.values()) out.push(`CLOSED_LOG ${istStamp(c.ms)} x${n} ${cut(c.msg, 90)} ${cut(JSON.stringify(c.detail), 300)}`);

    out.push('== REFUSED DATES AND STATUS per IPO (distinct, newest last)');
    for (const [item, ms] of [...guards].sort((a, b) => a[1] - b[1]).slice(-40)) out.push(`GUARD ${istStamp(ms)} ${cut(item, 260)}`);

    out.push('== COUNTS per IST day');
    for (const [key, row] of [...counted].sort((a, b) => a[0].localeCompare(b[0]))) out.push(`COUNT ${key} n=${row.n} first=${istTime(row.first)} last=${istTime(row.last)}`);

    out.push('== FINAL SUBSCRIPTION per-IPO outcomes (distinct, newest last)');
    for (const [item, row] of [...finalItems].sort((a, b) => a[1].last - b[1].last).slice(-60)) out.push(`FINAL ${istStamp(row.last)} x${row.n} since=${istStamp(row.first)} ${cut(item, 260)}`);
    return out;
  }

  return { add, report };
}

/** Right join / wrong join / held / double page counts over the EARLY_BIND payloads. */
export function joinCounts(binds) {
  const bound = binds.filter((b) => String(b.verdict).startsWith('BIND'));
  return {
    total: binds.length,
    right: bound.filter((b) => b.correct === true).length,
    wrong: bound.filter((b) => b.correct !== true && b.correct !== null).length,
    unproven: bound.filter((b) => b.correct === null).length,
    held: binds.length - bound.length,
    // A record the rule sends to its own page, though the list page is its own, is a second page.
    double: binds.filter((b) => Number(b.twins) > 0 || (b.verdict === 'OWN_PAGE' && b.correct === false)).length,
  };
}

const STEPS_SQL = `
  SELECT to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, step,
         count(*) FILTER (WHERE status = 'ok')::int AS ok, count(*) FILTER (WHERE status = 'failed')::int AS failed,
         count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE trigger = 'deploy')::int AS by_deploy,
         to_char(min((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'HH24:MI') AS first,
         to_char(max((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'HH24:MI') AS last
    FROM scraper_steps WHERE created_at >= $1 GROUP BY 1, 2 ORDER BY 1, 2`;
const REASONS_SQL = `
  SELECT step, status, left(reason, 160) AS reason, count(*)::int AS n,
         to_char(max((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata'), 'MM-DD HH24:MI') AS last
    FROM scraper_steps WHERE created_at >= $1 AND status <> 'ok' GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 40`;
// W1-21: one line per run of the data job's discovery step and of every job (W1-13), with its time, so the full-day
// test can tell a slot run from a run between slots, and two jobs at once from one after the other.
const RUNS_SQL = `
  SELECT to_char((created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS at, step, status,
         duration_ms, left(coalesce(reason, ''), 160) AS reason
    FROM scraper_steps WHERE created_at >= $1 AND (step = 'primarySourceDiscovery' OR step LIKE 'job:%')
   ORDER BY created_at DESC LIMIT 1500`;
const CLOSED_SQL = `
  SELECT i.slug, i.status::text AS status, i.close_date::text AS close_date, r.outcome::text AS outcome, r.cause_class::text AS cause,
         left(r.cause_detail, 140) AS detail, r.attempts, r.fields_written, r.fields_left_empty,
         to_char(r.last_attempt_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS last_attempt,
         ((r.last_attempt_at AT TIME ZONE 'Asia/Kolkata')::date - i.close_date) AS days_closed
    FROM closed_ipo_resourcing r JOIN ipos i ON i.id = r.ipo_id
   WHERE r.last_attempt_at >= $1 ORDER BY r.last_attempt_at LIMIT 400`;
const EARLY_SQL = `
  SELECT o.kind, o.claim_key, o.observed_on::text AS observed_on, o.payload, i.slug
    FROM identity_observations o LEFT JOIN ipos i ON i.id = o.ipo_id
   WHERE o.kind IN ('EARLY_ROW', 'EARLY_BIND') ORDER BY o.kind, o.created_at LIMIT 500`;
// W3-02 (requirement 3.4): what the proof lookup recorded that it would do, one line per distinct answer of each IPO that
// is upcoming, open or closed within 7 days (IST), beside what the row stores now; the totals cover every IPO.
const KEY_PROOF_SQL = `
  SELECT DISTINCT ON (i.slug, o.payload->'proof')
         i.slug, i.company_name AS name, i.status::text AS status, i.segment::text AS segment, i.open_date::text AS open_date, i.close_date::text AS close_date,
         i.isin, i.cin, i.bse_scrip_code AS scrip_code, i.bse_ipo_no, i.symbol, o.observed_on::text AS observed_on, o.payload
    FROM identity_observations o JOIN ipos i ON i.id = o.ipo_id
   WHERE o.kind = 'KEY_PROOF'
     AND (i.status::text IN ('UPCOMING', 'OPEN') OR i.close_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 7)
   ORDER BY i.slug, o.payload->'proof', o.observed_on DESC LIMIT 400`;
const KEY_PROOF_TOTAL_SQL = `
  SELECT payload->'proof'->>'verdict' AS verdict, coalesce(payload->'proof'->>'reason', payload->'proof'->>'odd', '-') AS detail,
         count(*)::int AS records, count(DISTINCT claim_key)::int AS ipos, min(observed_on)::text AS first, max(observed_on)::text AS last
    FROM identity_observations WHERE kind = 'KEY_PROOF' GROUP BY 1, 2 ORDER BY 1, 2`;
const SAME_START_SQL = `
  SELECT slug, status::text AS status, open_date::text AS open_date FROM ipos
   WHERE offering_type::text = 'IPO' AND split_part(slug, '-', 1) = split_part($1, '-', 1) AND split_part(slug, '-', 2) = split_part($1, '-', 2)
   ORDER BY slug LIMIT 6`;

async function readDb(env) {
  const days = parseDays(env.DAYS);
  const since = new Date(sinceMs(days, Date.now()));
  // scraper_steps.created_at is a naive UTC column; a plain string compares it without any zone shift.
  const sinceNaive = since.toISOString().slice(0, 19).replace('T', ' ');
  const pg = createRequire(env.PG_FROM)('pg');
  const client = new pg.Client({ connectionString: env.DATABASE_URL, options: '-c timezone=UTC' });
  const print = (tag, row) => console.log(`${tag} ${JSON.stringify(row)}`);
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '30s'");
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db;
    console.log(`connected database: ${db}`);
    if (db !== env.EXPECT_DB) throw new Error(`expected database ${env.EXPECT_DB}, got ${db}`);
    console.log(`== RUN LEDGER scraper_steps since ${istStamp(since.getTime())} IST (per IST day and step; the opening-day check writes no row here)`);
    for (const r of (await client.query(STEPS_SQL, [sinceNaive])).rows) {
      console.log(`STEP ${r.day} ${r.step} ok=${r.ok} failed=${r.failed} skipped=${r.skipped} by_deploy=${r.by_deploy} first=${r.first} last=${r.last}`);
    }
    for (const r of (await client.query(REASONS_SQL, [sinceNaive])).rows) console.log(`STEP_REASON ${r.step} ${r.status} n=${r.n} last=${r.last} ${cut(r.reason, 160)}`);
    for (const r of (await client.query(RUNS_SQL, [sinceNaive])).rows.reverse()) console.log(`RUN ${r.at} ${r.step} ${r.status} ${r.duration_ms} ${cut(r.reason, 160)}`);
    const closed = (await client.query(CLOSED_SQL, [since.toISOString()])).rows;
    const tally = {};
    for (const r of closed) {
      const key = `${r.outcome}/${r.cause ?? '-'}`;
      tally[key] = (tally[key] ?? 0) + 1;
    }
    console.log(`== CLOSED-IPO JOB: IPOs last attempted in the window (one row per IPO, latest attempt only)`);
    console.log(`CLOSED_TOTAL ipos=${closed.length} closed_over_7_days=${closed.filter((r) => r.days_closed > 7).length} ${JSON.stringify(tally)}`);
    for (const r of closed) console.log(`CLOSED_IPO ${r.last_attempt} ${r.slug} ${r.status} closed=${r.close_date} days=${r.days_closed} ${r.outcome}/${r.cause ?? '-'} attempts=${r.attempts} written=${r.fields_written} empty=${r.fields_left_empty} ${cut(r.detail, 140)}`);
    const early = (await client.query(EARLY_SQL)).rows;
    const rows = early.filter((r) => r.kind === 'EARLY_ROW');
    const binds = early.filter((r) => r.kind === 'EARLY_BIND');
    console.log('== EARLY CHITTORGARH PAGES (identity_observations, all time)');
    console.log(`EARLY_TOTAL pages_recorded=${rows.length} ${JSON.stringify(joinCounts(binds.map((b) => b.payload)))}`);
    for (const r of rows) print('EARLY_ROW', { seen: r.observed_on, page: r.claim_key, name: r.payload.name, opens: r.payload.openDate, rowExisted: r.payload.rowExisted });
    for (const r of binds) {
      print('EARLY_BIND', { seen: r.observed_on, page: r.claim_key, pageName: r.payload.pageName, slug: r.slug ?? r.payload.slug, verdict: r.payload.verdict, correct: r.payload.correct, twins: r.payload.twins });
      if (Number(r.payload.twins) > 0) print('EARLY_SAME_NAME', (await client.query(SAME_START_SQL, [r.slug ?? r.payload.slug])).rows);
    }
    console.log('== PROOF LOOKUP, what it would have done (identity_observations KEY_PROOF)');
    for (const r of (await client.query(KEY_PROOF_TOTAL_SQL)).rows) print('KEY_PROOF_TOTAL', r);
    const proofs = (await client.query(KEY_PROOF_SQL)).rows;
    console.log(`KEY_PROOF_CURRENT lines=${proofs.length} ipos=${new Set(proofs.map((r) => r.slug)).size}`);
    for (const r of proofs) {
      const { payload, ...stored } = r;
      print('KEY_PROOF', { ...stored, exchange: payload.exchange, cover: payload.cover, third: payload.third, proof: payload.proof, errors: payload.errors, filed: payload.filed });
    }
    await client.query('ROLLBACK');
    return 0;
  } catch (err) {
    console.log(`READING FAILED: ${err.message} (code ${err.code ?? 'n/a'}${err.cause ? `, cause ${err.cause.message}` : ''})`);
    return 1;
  } finally {
    await client.end().catch(() => {});
  }
}

async function readLog(env) {
  const summary = createLogSummary(sinceMs(parseDays(env.DAYS), Date.now()));
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) summary.add(line);
  for (const line of summary.report()) console.log(line);
  return 0;
}

async function main(mode) {
  if (mode !== 'db' && mode !== 'log') throw new Error('REFUSED: mode must be db or log');
  // exitCode, never process.exit(): exit() cuts a piped stdout short.
  process.exitCode = await (mode === 'db' ? readDb : readLog)(process.env);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv[2]);
