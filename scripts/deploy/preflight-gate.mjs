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
  return { ok: true, url: newest.html_url, ageH };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, sha, maxAge = '24', now] = process.argv.slice(2);
  if (!file || !sha) { console.error('usage: preflight-gate.mjs <runs.json> <sha> [maxAgeHours] [nowMs]'); process.exit(2); }
  const res = findPassingPreflight(JSON.parse(fs.readFileSync(file, 'utf8')), sha, Number(maxAge), now ? Number(now) : Date.now());
  if (res.ok) { console.log(`PREFLIGHT_OK ${res.url} (${res.ageH.toFixed(1)} h old)`); process.exit(0); }
  console.error(`PREFLIGHT_REFUSED ${res.reason}`);
  process.exit(1);
}
