#!/usr/bin/env node
// Nightly hand-repair measure (tracker E-modules-1-2-open-items). A hand repair is a production value written by
// a person or by a hand-started correction or repair run, for an IPO that opened in the 30 days before that write.
// Two traces: (1) the database: audit_logs value writes and ADMIN field_sources stamped by a named writer;
// (2) GitHub Actions: repair workflows run with apply=true on prod, because most repair scripts write no audit row.
// SELECT only, one READ ONLY transaction. A trace that cannot be read is printed UNMEASURED, never counted as zero.
// Env: DATABASE_URL, EXPECT_DB, PG_FROM, GITHUB_TOKEN, GITHUB_REPOSITORY.
import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const WINDOW_DAYS = 30;
export const LOOKBACK_DAYS = 60;

export const WRITE_ACTIONS = [
  'Field Updated', 'List Updated', 'ADMIN_IDENTIFIER_MOVED', 'IPO_CREATED_BY_ADMIN', 'IPO Hidden', 'IPO Unhidden',
  'FIELD_OVERRIDE_REMOVED', 'LEGACY_CLEANUP', 'IPO Listing Reconciled', 'IDENTITY_HOLD_OVERRIDDEN',
];
// Writers that run by themselves. Anything else writing one of the actions above is a hand.
export const AUTOMATIC_ACTORS = ['SYSTEM', 'system (relaunch, OD-120)'];

const EXTRA_WORKFLOWS = [
  'correct-field.yml', 'reconcile-stuck-closed.yml', 'dedupe-ipo-intermediaries.yml', 'legacy-rows-apply.yml',
  'link-chittorgarh-page-report82.yml', 'fill-issue-type-fresh-ofs-report82-years.yml', 'rating-repair.yml',
];

export const repairWorkflows = (files) =>
  files.filter((f) => /^repair-.*\.yml$/.test(f) || EXTRA_WORKFLOWS.includes(f)).sort();

export const istDay = (date) => new Date(new Date(date).getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** True when the IPO opened in the WINDOW_DAYS up to and including `day`. */
export const isRecent = (openDate, day) => Boolean(openDate) && openDate <= day && openDate >= addDays(day, -WINDOW_DAYS);

export const isProdApply = (log) => /\bAPPLY: true\b/.test(log) && /\bSLOT: prod\b/.test(log);

/** Which IPOs an apply run's log names. `named` is false when it names no IPO at all, so nobody can be ruled out. */
export function ipoSlugsIn(log, slugs) {
  const tokens = new Set(log.toLowerCase().split(/[^a-z0-9-]+/));
  return [...slugs].filter((s) => tokens.has(s));
}

/**
 * events: [{ day, slug|null, trace }]. A null slug is an apply run that names no IPO; it counts against the day.
 * The streak is full IST days ending yesterday with no hand repair.
 */
export function summarise(events, openDates, today) {
  const byDay = new Map();
  for (const e of events) {
    if (e.slug !== null && !isRecent(openDates.get(e.slug), e.day)) continue;
    const d = byDay.get(e.day) ?? { ipos: new Set(), unattributed: 0 };
    if (e.slug === null) d.unattributed += 1;
    else d.ipos.add(e.slug);
    byDay.set(e.day, d);
  }
  let streak = 0;
  while (streak < LOOKBACK_DAYS && !byDay.has(addDays(today, -(streak + 1)))) streak += 1;
  const days = [];
  for (let i = 0; i <= 7; i += 1) {
    const day = addDays(today, -i);
    const d = byDay.get(day);
    days.push({ day, ipos: d ? [...d.ipos].sort() : [], unattributed: d?.unattributed ?? 0 });
  }
  return { streak, days };
}

export function format({ streak, days }, problems) {
  // "touched": written in the database, or named in the log of a prod apply run (a run can name an IPO it then skipped).
  const lines = days.map(
    (d) =>
      `HAND_REPAIRS day=${d.day} new_ipos_touched=${d.ipos.length} runs_naming_no_ipo=${d.unattributed}` +
      (d.ipos.length ? ` ipos=${d.ipos.join(',')}` : '')
  );
  for (const p of problems) lines.push(`HAND_REPAIRS_UNMEASURED ${p}`);
  const capped = streak >= LOOKBACK_DAYS ? '+' : '';
  lines.push(`HAND_REPAIRS_STREAK days_without_one=${problems.length ? 'UNMEASURED' : `${streak}${capped}`}`);
  return lines;
}

async function readDatabase(since) {
  const pg = createRequire(process.env.PG_FROM)('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, options: '-c timezone=UTC' });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db;
    if (db !== process.env.EXPECT_DB) throw new Error(`connected to ${db}, expected ${process.env.EXPECT_DB}`);
    const ipos = (await client.query('SELECT slug, open_date::text AS open_date FROM ipos')).rows;
    const writes = (
      await client.query(
        `SELECT i.slug, to_char(w.at + interval '330 minutes', 'YYYY-MM-DD') AS day FROM (
           SELECT ipo_id, timestamp AS at FROM audit_logs
            WHERE timestamp >= $1::date AND success AND action_type = ANY($2) AND NOT (admin_user = ANY($3))
           UNION ALL
           SELECT ipo_id, updated_at AS at FROM field_sources
            WHERE updated_at >= $1::date AND source = 'ADMIN' AND updated_by IS NOT NULL AND NOT (updated_by = ANY($3))
         ) w JOIN ipos i ON i.id = w.ipo_id`,
        [since, WRITE_ACTIONS, AUTOMATIC_ACTORS]
      )
    ).rows;
    await client.query('ROLLBACK');
    return {
      openDates: new Map(ipos.map((r) => [r.slug, r.open_date])),
      events: writes.map((r) => ({ day: r.day, slug: r.slug, trace: 'db' })),
    };
  } finally {
    await client.end();
  }
}

async function github(path, asText = false) {
  const res = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/${path}`, {
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}`);
  return asText ? res.text() : res.json();
}

export async function readActions(since, openDates, problems) {
  const events = [];
  for (const file of repairWorkflows(readdirSync('.github/workflows'))) {
    try {
      const runs = [];
      for (let page = 1; ; page += 1) {
        const body = await github(`actions/workflows/${file}/runs?per_page=100&page=${page}&created=%3E%3D${since}`);
        runs.push(...body.workflow_runs);
        if (body.workflow_runs.length < 100) break;
      }
      for (const run of runs) {
        const { jobs } = await github(`actions/runs/${run.id}/jobs`);
        for (const job of jobs.filter((j) => j.conclusion !== 'skipped')) {
          const log = await github(`actions/jobs/${job.id}/logs`, true);
          if (!isProdApply(log)) continue;
          const day = istDay(run.created_at);
          const named = ipoSlugsIn(log, openDates.keys());
          if (named.length === 0) events.push({ day, slug: null, trace: `${file}#${run.id}` });
          else for (const slug of named) events.push({ day, slug, trace: `${file}#${run.id}` });
        }
      }
    } catch (error) {
      problems.push(`trace=actions workflow=${file} cause=${error.message}`);
    }
  }
  return events;
}

async function main() {
  const today = istDay(new Date());
  const since = addDays(today, -LOOKBACK_DAYS);
  const { openDates, events } = await readDatabase(since);
  const problems = [];
  events.push(...(await readActions(since, openDates, problems)));
  for (const line of format(summarise(events, openDates, today), problems)) console.log(line);
  if (problems.length) process.exitCode = 3;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.log(`HAND_REPAIRS_UNMEASURED cause=${error.message}${error.cause ? ` (${error.cause.message ?? error.cause})` : ''}`);
    process.exit(1);
  });
}
