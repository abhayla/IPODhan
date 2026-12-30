// Preload for the stage tests: every request is written to FETCH_LOG and answered from memory.
import { appendFileSync } from 'node:fs';

const started = new Set();
const run = () => ({ id: 1, status: 'completed', conclusion: 'success', head_sha: process.env.FAKE_CANDIDATE, display_title: 'Release pre-flight slot=prod', updated_at: new Date().toISOString(), html_url: 'u' });

globalThis.fetch = async (url, options = {}) => {
  appendFileSync(process.env.FETCH_LOG, `${options.method ?? 'GET'} ${url}\n`);
  const json = (body) => new Response(JSON.stringify(body), { status: 200 });
  const u = String(url);
  if (u.includes('/api/version')) return json({ sha: process.env.FAKE_LIVE_SHA });
  const workflow = /\/actions\/workflows\/([\w-]+\.yml)/.exec(u)?.[1];
  if (workflow && options.method === 'POST') {
    started.add(workflow);
    return new Response(null, { status: 204 });
  }
  if (workflow) return json({ workflow_runs: started.has(workflow) ? [run()] : [] });
  if (u.endsWith('/actions/runs/1')) return json(run());
  if (u.includes('/commits/main')) return json({ sha: process.env.FAKE_CANDIDATE });
  if (u.includes('/git/matching-refs/')) return json([]);
  return json([]);
};
