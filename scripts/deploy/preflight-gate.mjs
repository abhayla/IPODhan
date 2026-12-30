#!/usr/bin/env node
// Decides whether a production deploy of <sha> has a passing release-preflight run behind it (R0b).
//
//   preflight-gate.mjs <runs.json> <sha> [maxAgeHours=24] [nowMs]   (slot is always prod here; a run counts only if its
//   run-name is `Release pre-flight slot=prod`)
//   runs.json = the `workflow_runs` array (or the whole response) of
//   GET /repos/{repo}/actions/workflows/release-preflight.yml/runs
// Exit 0 and prints the run url on a pass; exit 1 and prints the reason otherwise.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export function findPassingPreflight(runs, sha, maxAgeHours, nowMs, slot = 'prod') {
  const list = Array.isArray(runs) ? runs : (runs && runs.workflow_runs) || [];
  const title = `Release pre-flight slot=${slot}`;
  const forSha = list.filter((r) => r.head_sha === sha && r.display_title === title);
  if (forSha.length === 0) return { ok: false, reason: `no release-preflight run for slot=${slot} exists for ${sha} (runs seen: ${list.length})` };
  const passed = forSha.filter((r) => r.status === 'completed' && r.conclusion === 'success');
  if (passed.length === 0) {
    const last = forSha[0];
    return { ok: false, reason: `release-preflight for ${sha} has not passed (latest: ${last.status}/${last.conclusion ?? 'n/a'} ${last.html_url})` };
  }
  const newest = passed.reduce((a, b) => (Date.parse(b.updated_at) > Date.parse(a.updated_at) ? b : a));
  const ageH = (nowMs - Date.parse(newest.updated_at)) / 3_600_000;
  if (!(ageH <= maxAgeHours)) return { ok: false, reason: `release-preflight for ${sha} passed ${ageH.toFixed(1)} h ago, older than ${maxAgeHours} h (${newest.html_url}); run it again` };
  return { ok: true, url: newest.html_url, ageH, runId: newest.id };
}

// The pre-flight run stamps the state it judged (scripts/deploy/slot-fingerprint.sh) in the name of its last job,
// `Pre-flight fingerprint <64 hex>`. A pass whose stamp differs from the slot's state now, or that has none, is stale.
export function checkFingerprint(jobs, current) {
  const list = Array.isArray(jobs) ? jobs : (jobs && jobs.jobs) || [];
  const stamps = list.map((j) => /^Pre-flight fingerprint ([0-9a-f]{64})$/.exec(j.name || '')).filter(Boolean).map((m) => m[1]);
  if (stamps.length === 0) return { ok: false, reason: 'the pre-flight run carries no state fingerprint (an older run); run release-preflight.yml again' };
  if (!/^[0-9a-f]{64}$/.test(current || '')) return { ok: false, reason: 'the slot state fingerprint could not be computed now' };
  if (!stamps.includes(current)) return { ok: false, reason: `the slot's schema, ledger or ENABLE_ flags changed since the pre-flight passed (then ${stamps[0].slice(0, 12)}, now ${current.slice(0, 12)}); run release-preflight.yml again` };
  return { ok: true, stamp: current };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv[2] === 'fingerprint') {
    const [, , , jobsFile, current] = process.argv;
    const fp = checkFingerprint(JSON.parse(fs.readFileSync(jobsFile, 'utf8')), current);
    if (fp.ok) { console.log(`PREFLIGHT_STATE_OK ${fp.stamp.slice(0, 12)}`); process.exit(0); }
    console.error(`PREFLIGHT_REFUSED ${fp.reason}`);
    process.exit(1);
  }
  const [file, sha, maxAge = '24', now] = process.argv.slice(2);
  if (!file || !sha) { console.error('usage: preflight-gate.mjs <runs.json> <sha> [maxAgeHours] [nowMs]'); process.exit(2); }
  const res = findPassingPreflight(JSON.parse(fs.readFileSync(file, 'utf8')), sha, Number(maxAge), now ? Number(now) : Date.now());
  if (res.ok) { console.log(`PREFLIGHT_OK ${res.url} (${res.ageH.toFixed(1)} h old) run_id=${res.runId}`); process.exit(0); }
  console.error(`PREFLIGHT_REFUSED ${res.reason}`);
  process.exit(1);
}
