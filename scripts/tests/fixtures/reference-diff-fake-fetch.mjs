// Preload for running audit-reference-diff.mjs end to end without a network: FAKE_REFERENCE names a
// JSON file { now, report82: [rows], site: [list rows] }. The clock is pinned to `now`.
import { readFileSync } from 'node:fs';

const world = JSON.parse(readFileSync(process.env.FAKE_REFERENCE, 'utf8'));
const RealDate = Date;
const pinned = RealDate.parse(world.now);
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [pinned])); }
  static now() { return pinned; }
};

const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => '' });
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname === 'webnodejs.chittorgarh.com') {
    const [, , , , , page, , , , , category] = url.pathname.split('/');
    return json({ reportTableData: page === '1' && category === 'mainboard' ? world.report82 : [] });
  }
  if (url.pathname === '/api/ipos') return json({ data: world.site, pagination: { hasMore: false } });
  if (url.pathname === '/api/ipos/history') return json({ data: [{ slug: 'old-history-row', listingDate: '2026-01-05', listingClose: 10 }], pagination: { hasMore: false } });
  if (url.pathname === '/api/version') return json({ data: { sha: 'abc' } });
  const slug = url.pathname.split('/').pop();
  return json({ ipo: world.site.find((r) => r.slug === slug) ?? {}, ipoDetails: {}, financialData: {} });
};
