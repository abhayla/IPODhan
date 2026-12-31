import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareSites, readSources, parseEnv, unknownSwitchFiles } from '../effective-flags.mjs';

const SLOT_SWITCHES = 'packages/shared/src/utils/slot-switches.ts';
const registry = (decided, proven = []) => ({
  path: SLOT_SWITCHES,
  text: `export const SLOT_DECIDED_SWITCHES = [\n${decided.map((n) => `  '${n}',`).join('\n')}\n] as const;\nexport const PRODUCTION_PROVEN_SWITCHES = [\n${proven.map((n) => `  // why\n  '${n}',`).join('\n')}\n] as const satisfies readonly string[];\n`,
});
const SCRAPER = 'scraper/src/config/feature-flags.ts';
const WEB = 'web/lib/page.ts';
const src = (p, text) => ({ path: p, text });
const sites = (stg = {}, prd = {}) => ({
  staging: { web: stg.web ?? '', scraper: stg.scraper ?? '' },
  prod: { web: prd.web ?? '', scraper: prd.scraper ?? '' },
});
const rows = (files, env) => compareSites(files, env).map((d) => [d.flag, d.staging, d.prod, d.sites.join('+')]);

const CODE = [
  registry([]),
  src(SCRAPER, `A: slotAwareFlagDefault('ENABLE_SLOTTY'), B: process.env.ENABLE_PLAIN === 'true', C: slotAwareFlagDefault( 'ENABLE_OTHER' )`),
];
const both = (text) => ({ scraper: text });

test('a slot-aware switch with no line is on on the test site and off on live: it differs though no line is missing', () => {
  assert.deepEqual(rows(CODE, sites(both('ENABLE_PLAIN=true\n'), both('ENABLE_PLAIN=true\n'))), [
    ['ENABLE_OTHER', 'on', 'off', 'scraper'],
    ['ENABLE_SLOTTY', 'on', 'off', 'scraper'],
  ]);
});

test('an explicit line on live removes the difference; a blank or unrecognised value is off', () => {
  assert.deepEqual(rows(CODE, sites({}, both('ENABLE_SLOTTY=true\nENABLE_OTHER="1"\n'))), []);
  assert.deepEqual(rows(CODE, sites({}, both('ENABLE_SLOTTY=\nENABLE_OTHER=maybe\n'))).map((r) => r[2]), ['off', 'off']);
});

test('a plain switch is on only for the exact string true', () => {
  const on = 'ENABLE_PLAIN=true\nENABLE_SLOTTY=true\nENABLE_OTHER=true\n';
  for (const v of ['1', 'TRUE', 'yes']) {
    assert.deepEqual(rows(CODE, sites(both(on), both(on.replace('ENABLE_PLAIN=true', `ENABLE_PLAIN=${v}`)))).map((r) => r[0]), ['ENABLE_PLAIN']);
  }
  assert.deepEqual(rows(CODE, sites(both('ENABLE_SLOTTY=1\nENABLE_OTHER=1\n'), both('ENABLE_PLAIN=false\nENABLE_SLOTTY=true\nENABLE_OTHER=true\n'))), []);
});

test('14.11 case 1: a switch listed only in slot-switches.ts, on on the test site and unset on live, is listed', () => {
  assert.deepEqual(rows([registry(['ENABLE_ONLY_LISTED'])], sites()), [['ENABLE_ONLY_LISTED', 'on', 'off', 'scraper+web']]);
  const files = [registry(['ENABLE_DOC_X', 'ENABLE_DOC_Y'], ['ENABLE_DOC_Y']), src('scraper/src/services/r.ts', `const S = ['ENABLE_DOC_X', 'ENABLE_DOC_Y'];`)];
  assert.deepEqual(rows(files, sites()), [['ENABLE_DOC_X', 'on', 'off', 'scraper']]);
});

test('14.11 case 2: a web-only switch that differs is reported, whether set in web.env.local or decided by slot', () => {
  const plain = [registry([]), src(WEB, `process.env.ENABLE_WEB_PLAIN === 'true'; env.ADMIN_PANEL_ENABLED === 'true'`)];
  assert.deepEqual(rows(plain, sites({ web: 'ENABLE_WEB_PLAIN=true\nADMIN_PANEL_ENABLED=true\n' })), [
    ['ADMIN_PANEL_ENABLED', 'on', 'off', 'web'],
    ['ENABLE_WEB_PLAIN', 'on', 'off', 'web'],
  ]);
  const slot = [registry(['ENABLE_WEB_BLOCK']), src(WEB, `switchOn('ENABLE_WEB_BLOCK')`)];
  // scraper.env cannot hide what the web process runs.
  assert.deepEqual(rows(slot, sites({ scraper: 'ENABLE_WEB_BLOCK=true\n' }, { scraper: 'ENABLE_WEB_BLOCK=true\n' })), [['ENABLE_WEB_BLOCK', 'on', 'off', 'web']]);
});

test('switches that are not ENABLE_ named, default on, or carry a mode are compared as the code reads them', () => {
  const files = [
    registry([]),
    src('packages/shared/src/write-path/a.ts', `const G = { main: 'WRITE_GATE_ENFORCE_MAIN' };\nenv.ENABLE_HOLD?.trim().toLowerCase() !== 'false';\nconst v = env.ENABLE_ORDER?.trim().toLowerCase();\nenv.ADMIN_CLAIM_ONLY !== '1';\nparseInt(process.env.CONSOLIDATION_PERCENTAGE || '0')`),
  ];
  assert.deepEqual(rows(files, sites()), []);
  assert.deepEqual(rows(files, sites({ scraper: 'ENABLE_HOLD=true\n' })), []);
  const d = rows(files, sites({ scraper: 'ENABLE_HOLD=false\nENABLE_ORDER=on\nWRITE_GATE_ENFORCE_MAIN=enforce\nADMIN_CLAIM_ONLY=1\nCONSOLIDATION_PERCENTAGE=100\n' }));
  assert.deepEqual(d, [
    ['ADMIN_CLAIM_ONLY', 'off', 'on', 'scraper'],
    ['CONSOLIDATION_PERCENTAGE', 'set', 'unset', 'scraper'],
    ['ENABLE_HOLD', 'off', 'on', 'scraper'],
    ['ENABLE_ORDER', 'set', 'unset', 'scraper'],
    ['WRITE_GATE_ENFORCE_MAIN', 'set', 'unset', 'scraper'],
  ]);
});

test('14.11 case 4: a new file that decides switches by its own rule fails the check instead of passing silently', () => {
  const byTheSlot = src('packages/shared/src/utils/new-switches.ts', `export const on = (n) => env.DEPLOY_SLOT === 'staging';`);
  const byComputedName = src('web/lib/new-toggles.ts', 'export const on = (name) => process.env[name] === "yes";');
  const byDestructuring = src('scraper/src/new.ts', 'const { ENABLE_Z } = process.env;');
  assert.deepEqual(unknownSwitchFiles([byTheSlot, byComputedName, byDestructuring]).map((u) => u.path), [byTheSlot.path, byComputedName.path, byDestructuring.path]);
  assert.deepEqual(unknownSwitchFiles([src(SCRAPER, `env.DEPLOY_SLOT === 'prod'; process.env[n]`), src('web/lib/x.ts', `// env[name] in a comment\nprocess.env.DEPLOY_SLOT ?? 'x'`)]), []);
});

test('parseEnv reads export, quotes, comments, CRLF and duplicate keys as the shell does', () => {
  assert.deepEqual(parseEnv('# c\nexport ENABLE_A="true"\nENABLE_B=x\n'), { ENABLE_A: 'true', ENABLE_B: 'x' });
  assert.deepEqual(parseEnv('ENABLE_A=true # note\r\nENABLE_B="x # y" tail\nENABLE_C=1\nENABLE_C=true\n'), { ENABLE_A: 'true', ENABLE_B: 'x # y', ENABLE_C: 'true' });
});

const CLI = path.join('scripts', 'deploy', 'effective-flags.mjs');
function cli(files, env, accepted) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ef-'));
  const w = (rel, c) => { const p = path.join(d, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); return p; };
  for (const f of files) w(path.join('repo', f.path), f.text);
  for (const slot of ['staging', 'prod']) { w(`${slot}/web.env.local`, env[slot].web); w(`${slot}/scraper.env`, env[slot].scraper); }
  const args = [CLI, path.join(d, 'repo'), path.join(d, 'staging'), path.join(d, 'prod')];
  if (accepted) args.push(w('a.json', JSON.stringify(accepted)));
  return spawnSync('node', args, { encoding: 'utf8' });
}

test('14.11 case 3: an unlisted difference fails, a listed test-site switch passes, values are never printed', () => {
  const env = sites(both('ENABLE_PLAIN=true\nENABLE_SECRETISH=supersecretvalue\n'), both('ENABLE_PLAIN=true\n'));
  const bad = cli(CODE, env);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FLAG_DIFFERS ENABLE_SLOTTY staging=on prod=off site=scraper slot-aware-default NOT_ACCEPTED/);
  assert.doesNotMatch(bad.stdout, /supersecretvalue/);
  const good = cli(CODE, env, ['ENABLE_SLOTTY', 'ENABLE_OTHER'].map((flag) => ({ flag, staging: 'on', prod: 'off', reason: 'r', tracker: 'T' })));
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.match(good.stdout, /ACCEPTED \(T: r\)/);
});

test('CLI: an unknown switch file fails even with no difference; an unreadable registry refuses to pass', () => {
  const unknown = cli([registry([]), src('web/lib/new.ts', 'process.env[n]')], sites());
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, /UNKNOWN_SWITCH_FILE web\/lib\/new\.ts/);
  assert.equal(cli([src(SCRAPER, '')], sites()).status, 2);
});

test('the real code: every switch file is known, web-only and registry switches are seen, the accepted list matches', () => {
  const files = readSources('.');
  assert.deepEqual(unknownSwitchFiles(files), []);
  const diffs = compareSites(files, sites());
  const flag = (n) => diffs.find((d) => d.flag === n);
  assert.deepEqual([flag('ENABLE_SHAREHOLDING_BLOCK')?.staging, flag('ENABLE_SHAREHOLDING_BLOCK')?.prod], ['on', 'off']);
  assert.ok(flag('ENABLE_SHAREHOLDING_BLOCK').sites.includes('web'));
  assert.deepEqual([flag('ENABLE_EARLY_PAGE_JOIN')?.staging, flag('ENABLE_EARLY_PAGE_JOIN')?.prod], ['on', 'off']);
  const accepted = JSON.parse(fs.readFileSync('docs/ops/accepted-flag-differences.json', 'utf8')).find((e) => e.flag === 'ENABLE_EARLY_PAGE_JOIN');
  assert.deepEqual([accepted?.staging, accepted?.prod], ['on', 'off']);
});
