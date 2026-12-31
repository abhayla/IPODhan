/**
 * The reserve reading of NSE's page, run as the live server runs it (tsx, real browser).
 * Vitest does not add esbuild's `__name` helper, so an in-process test cannot see this fault.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { istDateIso } from '../../../src/scheduler/due-step-cycle.js';

const run = promisify(execFile);
const scraperDir = path.resolve(__dirname, '../../..');
const tsxCli = path.join(path.dirname(createRequire(import.meta.url).resolve('tsx/package.json')), 'dist/cli.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nse-page-'));
const key = path.join(dir, 'key.pem');
const cert = path.join(dir, 'cert.pem');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = (days: number) => istDateIso(new Date(Date.now() + days * 86_400_000));
const nse = (days: number) => {
  const [y, m, d] = iso(days).split('-');
  return `${d}-${MONTHS[Number(m) - 1]}-${y}`;
};
const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const table = (rows: string[]) =>
  `<div data-tabid="tab-1">Current</div><table><thead><tr><th>Company Name</th><th>Security Type</th>` +
  `<th>Issue Start Date</th><th>Issue End Date</th><th>Status</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;

async function read(api: number | 'empty', rows: string[]) {
  const file = path.join(dir, `scenario-${api}-${rows.length}.json`);
  fs.writeFileSync(file, JSON.stringify({ api, html: `<html><body>${table(rows)}</body></html>`, key, cert }));
  const { stdout } = await run(process.execPath, [tsxCli, 'tests/fixtures/nse/page-read-live-way.ts', file], {
    cwd: scraperDir,
    env: { ...process.env, LOG_LEVEL: 'warn' },
    maxBuffer: 20 * 1024 * 1024,
    timeout: 90_000,
  });
  // A function of ours sent into the page must run there (the shared page set-up in utils/browser.ts).
  expect(stdout).not.toContain('__name is not defined');
  // The logger may write after the result line.
  return JSON.parse(stdout.split('\nRESULT=')[1].split('\n')[0]);
}

describe('NSE page reading, started the live way', () => {
  beforeAll(() => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=www.nseindia.com', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each([500, 'empty'] as const)('service answering %s: the open row on the page is used', async (api) => {
    const result = await read(api, [row('Browser Found Limited', 'SME', nse(-1), nse(2), 'Active')]);
    expect(result.ipos).toEqual([
      expect.objectContaining({
        companyName: 'Browser Found Limited',
        segment: 'SME',
        offeringType: 'IPO',
        status: 'OPEN',
        openDate: iso(-1),
        closeDate: iso(2),
        listingExchange: 'NSE',
      }),
    ]);
    expect(result.readFailures).toBeUndefined();
  }, 120_000);

  it('a broken row is reported and the good row is still used', async () => {
    const result = await read('empty', [
      row('Broken Row Limited', 'EQ', 'soon', nse(2), 'Active'),
      row('Good Row Company Limited', 'EQ', nse(-1), nse(2), 'Active'),
    ]);
    expect(result.ipos.map((i: { companyName: string }) => i.companyName)).toEqual(['Good Row Company Limited']);
    expect(result.readFailures).toEqual([expect.stringContaining('Broken Row Limited')]);
  }, 120_000);
});
