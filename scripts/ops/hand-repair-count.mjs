#!/usr/bin/env node
// Nightly hand-repair measure (tracker E-modules-1-2-open-items). A hand repair is a production value written by
// a person or by a hand-started correction or repair run, for an IPO that opened in the 30 days before that write.
// Two traces: (1) the database: audit_logs value writes, ADMIN field_sources stamped by a named writer and saved
// admin overrides;
// (2) GitHub Actions: repair workflows run with apply=true on prod, because most repair scripts write no audit row.
// SELECT only, one READ ONLY transaction. A trace that cannot be read is printed UNMEASURED, never counted as zero.
// Env: DATABASE_URL, EXPECT_DB, PG_FROM, GITHUB_TOKEN, GITHUB_REPOSITORY.
import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const WINDOW_DAYS = 30;
export const LOOKBACK_DAYS = 60;

// Audit actions that write no IPO data. Every other action by a hand counts, so an admin screen added later is
// counted without being listed here.
export const NON_WRITE_ACTIONS = [
  'Admin Login', 'Admin Logout', 'Cache Cleared', 'Notification Sent', 'Settings Changed', 'VALIDATION_FAILURE',
  'IDENTITY_HELD_FOR_REVIEW', 'IDENTITY_SEPARATE_OFFERING_CREATED',
];
// A write whose IPO row cannot be found (deleted, or an edit logged without one) is still a hand repair.
export const UNKNOWN_IPO = 'unknown-ipo';
// Writers that run by themselves. Anything else writing one of the actions above is a hand.
export const AUTOMATIC_ACTORS = ['SYSTEM', 'system (relaunch, OD-120)'];

const EXTRA_WORKFLOWS = [
  'correct-field.yml', 'reconcile-stuck-closed.yml', 'dedupe-ipo-intermediaries.yml', 'legacy-rows-apply.yml',
  'link-chittorgarh-page-report82.yml', 'fill-issue-type-fresh-ofs-report82-years.yml', 'rating-repair.yml',
  'reread-one-ipo.yml',
];

export const repairWorkflows = (files) =>
  files.filter((f) => /^repair-.*\.yml$/.test(f) || EXTRA_WORKFLOWS.includes(f)).sort();

export const istDay = (date) => new Date(new Date(date).getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A new IPO on `day`: not open yet, no open date, or opened in the WINDOW_DAYS before it. */
export const isRecent = (openDate, day) => !openDate || openDate >= addDays(day, -WINDOW_DAYS);

export const isProdApply = (log) => /\bAPPLY: true\b/.test(log) && /\bSLOT: prod\b/.test(log);

/** Which IPOs an apply run's log names. `named` is false when it names no IPO at all, so nobody can be ruled out. */
export function ipoSlugsIn(log, slugs) {
  const tokens = new Set(log.toLowerCase().split(/[^a-z0-9-]+/));
  return [...slugs].filter((s) => tokens.has(s));
}

/**
 * events: [{ day, slug|null, trace }]. trace 'db' is a value written in the database; any other trace is an IPO only
 * named in a prod apply run's log, which can name IPOs it then skipped, so the two are counted apart.
 * A null slug is an apply run that names no IPO. `new30` keeps IPOs that opened in the window; `all` keeps every IPO.
 * A streak is 0 when today already has one, else the full IST days ending yesterday with nothing.
 */
export function summarise(events, openDates, today) {
  const scopes = {};
  for (const scope of ['new30', 'all']) {
    const byDay = new Map();
    for (const e of events) {
      if (scope === 'new30' && e.slug !== null && !isRecent(openDates.get(e.slug), e.day)) continue;
      const d = byDay.get(e.day) ?? { changed: new Set(), named: new Set(), unattributed: 0 };
      if (e.slug === null) d.unattributed += 1;
      else (e.trace === 'db' ? d.changed : d.named).add(e.slug);
      byDay.set(e.day, d);
    }
    const streak = (dirty) => {
      if (dirty(byDay.get(today))) return 0;
      let n = 0;
      while (n < LOOKBACK_DAYS && !dirty(byDay.get(addDays(today, -(n + 1))))) n += 1;
      return n;
    };
    const days = [];
    for (let i = 0; i <= 7; i += 1) {
      const day = addDays(today, -i);
      const d = byDay.get(day);
      days.push({ day, changed: d ? [...d.changed].sort() : [], named: d ? [...d.named].sort() : [], unattributed: d?.unattributed ?? 0 });
    }
    scopes[scope] = { days, streakChanged: streak((d) => d?.changed.size), streakWithRuns: streak(Boolean) };
  }
  return scopes;
}

export function format(scopes, problems) {
  const show = (n) => (problems.length ? 'UNMEASURED' : `${n}${n >= LOOKBACK_DAYS ? '+' : ''}`);
  const lines = [];
  for (const [scope, { days }] of Object.entries(scopes)) {
    for (const d of days) {
      lines.push(
        `HAND_REPAIRS scope=${scope} day=${d.day} ipos_changed=${d.changed.length} ipos_named_in_apply_run=${d.named.length} runs_naming_no_ipo=${d.unattributed}` +
          (d.changed.length ? ` changed=${d.changed.join(',')}` : '')
      );
    }
  }
  for (const p of problems) lines.push(`HAND_REPAIRS_UNMEASURED ${p}`);
  // The answer counts every IPO and every prod apply run: a run can write without leaving an audit row.
  lines.push(`HAND_REPAIRS_ANSWER days_without_a_hand_repair=${show(scopes.all.streakWithRuns)}`);
  lines.push(`HAND_REPAIRS_NEW_IPOS_ONLY days_without_a_repair_on_a_new_ipo=${show(scopes.new30.streakWithRuns)} (older IPOs excluded, not the answer)`);
  return lines;
}

// A list edit logs row labels, which stay equal when only a figure changes, so equal old and new values still count.
// $1 first day read, $2 audit actions that write nothing, $3 automatic writers. An identity hold release is logged
// before the row has an id, so it is matched by slug. A saved admin override writes no audit row, so its own table is
// read.
export const WRITES_SQL = `SELECT COALESCE(i.slug, '${UNKNOWN_IPO}') AS slug, to_char(w.at + interval '330 minutes', 'YYYY-MM-DD') AS day FROM (
   SELECT ipo_id, timestamp AS at, new_value AS slug FROM audit_logs
    WHERE timestamp >= $1::date AND success AND NOT (action_type = ANY($2)) AND NOT (admin_user = ANY($3))
   UNION ALL
   SELECT ipo_id, updated_at AS at, NULL AS slug FROM field_sources
    WHERE updated_at >= $1::date AND source = 'ADMIN' AND updated_by IS NOT NULL AND NOT (updated_by = ANY($3))
   UNION ALL
   SELECT ipo_id, created_at AS at, NULL AS slug FROM ipo_field_overrides
    WHERE created_at >= $1::date AND NOT (created_by = ANY($3))
 ) w LEFT JOIN ipos i ON i.id = w.ipo_id OR (w.ipo_id IS NULL AND i.slug = w.slug)`;

async function readDatabase(since) {
  const pg = createRequire(process.env.PG_FROM)('pg');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, options: '-c timezone=UTC' });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const db = (await client.query('SELECT current_database() AS db')).rows[0].db;
    if (db !== process.env.EXPECT_DB) throw new Error(`connected to ${db}, expected ${process.env.EXPECT_DB}`);
    const ipos = (await client.query('SELECT slug, open_date::text AS open_date FROM ipos')).rows;
    const writes = (await client.query(WRITES_SQL, [since, NON_WRITE_ACTIONS, AUTOMATIC_ACTORS])).rows;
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
        const { jobs } = await github(`actions/runs/${run.id}/jobs?filter=all&per_page=100`);
        for (const job of jobs.filter((j) => j.conclusion !== 'skipped')) {
          const log = await github(`actions/jobs/${job.id}/logs`, true);
          if (!isProdApply(log)) continue;
          const day = istDay(job.started_at ?? run.created_at);
          const named = ipoSlugsIn(log, openDates.keys());
          if (named.length === 0) events.push({ day, slug: null, trace: 'run' });
          else for (const slug of named) events.push({ day, slug, trace: 'run' });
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
