// Preload for the stage tests: every request is written to FETCH_LOG and answered from memory.
import { appendFileSync } from 'node:fs';

globalThis.fetch = async (url, options = {}) => {
  appendFileSync(process.env.FETCH_LOG, `${options.method ?? 'GET'} ${url}\n`);
  const json = (body) => new Response(JSON.stringify(body), { status: 200 });
  const u = String(url);
  if (u.includes('/api/version')) return json({ sha: process.env.FAKE_LIVE_SHA });
  if (u.includes('/actions/workflows/')) return json({ workflow_runs: [] });
  if (u.includes('/git/matching-refs/')) return json([]);
  return json([]);
};
