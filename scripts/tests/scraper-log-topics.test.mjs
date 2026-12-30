/**
 * E-log-topics-missing: a fix is proven on production by its wake-log line, and the log reader prints only the
 * lines of a fixed topic. Each sample below is the message the scraper logs; its topic must match it, and every
 * offered topic must have a case (an option without one refuses at run time).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const yml = readFileSync(new URL('.github/workflows/scraper-log-readings.yml', root), 'utf8');
const options = yml.match(/options: \[(outage-visit[^\]]*)\]/)[1].split(',').map((s) => s.trim());
const patterns = new Map([...yml.matchAll(/^\s+([a-z0-9-]+)\) PATTERN='([^']*)' ;;/gm)].map((m) => [m[1], m[2]]));

const SAMPLES = [
  ['contact-fill', 'scraper/src/services/chittorgarh-issuer-contact-fill.ts', 'issuer contact fill complete'],
  ['market-maker', 'scraper/src/services/market-maker-fill.ts', 'Market maker shares fill'],
  ['listing-date', 'scraper/src/scheduler/jobs/listing-existence-job.ts', '[listing-existence] read'],
  ['listing-date', 'scraper/src/scrapers/listing-performance-updater.ts', 'Listing day prices read from the exchange daily files'],
  ['typo-twins', 'scraper/src/scheduler/jobs/duplicate-sweep-job.ts', '[typo-twins] plan'],
  ['slug-rename', 'scraper/src/services/slug-rename.ts', '[slug-rename] plan'],
  ['od-131', 'scraper/src/services/data-persister.ts', 'OD-131 - refused value(s) not stored'],
  ['holiday-list', 'scraper/src/index.ts', 'reference:HOLIDAY_LIST'],
  ['value-fill', 'scraper/src/services/chittorgarh-value-fill.ts', 'chittorgarh value fill complete'],
  ['release-proof', 'scraper/src/scheduler/jobs/withdrawal-job.ts', '[withdrawal] read complete'],
  ['release-proof', 'scraper/src/index.ts', 'Withdrawal read failed (non-fatal)'],
  ['release-proof', 'scraper/src/services/chittorgarh-sme-category-fill.ts', 'chittorgarh sme category fill complete'],
  ['release-proof', 'scraper/src/scheduler/live-dates-status.ts', 'live dates: run complete'],
  ['release-proof', 'scraper/src/services/exchange-pull-notice.ts', 'exchange states the issue is pulled'],
  ['release-proof', 'scraper/src/services/stated-pull-notice.ts', 'pull notice alert not sent'],
  ['release-proof', 'scraper/src/services/unread-pull-notice.ts', 'Unread pull notice alert not sent'],
  ['release-proof', 'scraper/src/services/unread-pull-notice.ts', 'Unread pull notice alert failed'],
  ['release-proof', 'scraper/src/services/admin-alerts.ts', 'Admin wrong-close alert NOT sent'],
  ['release-proof', 'scraper/src/services/admin-alerts.ts', 'Admin wrong-close alert failed'],
  ['release-proof', 'scraper/src/services/job-failure-alerts.ts', 'Job failure alert sent'],
  ['release-proof', 'scraper/src/services/job-failure-alerts.ts', 'Job failure alert NOT sent'],
  ['release-proof', 'scraper/src/services/job-failure-alerts.ts', 'Job failure alert failed'],
  ['release-proof', 'scraper/src/services/job-failure-alerts.ts', 'Job failure sweep failed'],
  ['release-proof', 'scraper/src/services/job-failure-alerts.ts', 'Job failures for the digest not read'],
  ['release-proof', 'scraper/src/services/job-failure-alerts.ts', 'Jobs that never started not checked'],
];

test('every offered topic has a case', () => {
  assert.deepEqual(options.filter((o) => !patterns.has(o)), []);
});

for (const [topic, source, message] of SAMPLES) {
  test(`topic ${topic} prints "${message}"`, () => {
    assert.ok(readFileSync(new URL(source, root), 'utf8').includes(message), `${source} no longer logs it`);
    assert.ok(options.includes(topic), `${topic} is not offered`);
    assert.match(`{"level":30,"msg":"${message}"}`, new RegExp(patterns.get(topic)));
  });
}
