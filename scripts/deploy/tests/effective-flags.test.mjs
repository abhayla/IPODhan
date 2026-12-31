import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareSlots, slotAwareFlags, parseEnv } from '../effective-flags.mjs';

const SRC = `A: slotAwareFlagDefault('ENABLE_SLOTTY'), B: process.env.ENABLE_PLAIN === 'true', C: slotAwareFlagDefault( 'ENABLE_OTHER' )`;

test('reads the slot-aware set from the code', () => {
  assert.deepEqual(slotAwareFlags(SRC), ['ENABLE_SLOTTY', 'ENABLE_OTHER']);
});
test('a slot-aware flag with no line is ON in staging and OFF in prod: it differs even though no line is missing', () => {
  const d = compareSlots(SRC, 'ENABLE_PLAIN=true\n', 'ENABLE_PLAIN=true\n');
  assert.deepEqual(d.map((x) => [x.flag, x.staging, x.prod]), [['ENABLE_OTHER', 'on', 'off'], ['ENABLE_SLOTTY', 'on', 'off']]);
});
test('an explicit line on prod removes the difference', () => {
  const d = compareSlots(SRC, 'ENABLE_PLAIN=true\n', 'ENABLE_PLAIN=true\nENABLE_SLOTTY=true\nENABLE_OTHER="1"\n');
  assert.deepEqual(d, []);
});
test('a blank or unrecognised value is off (fail-closed), as in the code', () => {
  const d = compareSlots(SRC, '', 'ENABLE_SLOTTY=\nENABLE_OTHER=maybe\n');
  assert.deepEqual(d.map((x) => [x.flag, x.staging, x.prod]), [['ENABLE_OTHER', 'on', 'off'], ['ENABLE_SLOTTY', 'on', 'off']]);
});
test('a plain flag set on staging and absent on prod is reported; values are never part of the result', () => {
  const d = compareSlots(SRC, 'ENABLE_PLAIN=true\nENABLE_SLOTTY=true\nENABLE_OTHER=true\n', 'ENABLE_SLOTTY=true\nENABLE_OTHER=true\n');
  assert.deepEqual(d.map((x) => [x.flag, x.staging, x.prod]), [['ENABLE_PLAIN', 'on', 'off']]);
});
test('parseEnv handles export, quotes and comments', () => {
  assert.deepEqual(parseEnv('# c\nexport ENABLE_A="true"\nENABLE_B=x\n'), { ENABLE_A: 'true', ENABLE_B: 'x' });
});

test('inline comments, CRLF and duplicate keys read as the shell reads them', () => {
  assert.deepEqual(parseEnv('ENABLE_A=true # note\r\nENABLE_B="x # y" tail\nENABLE_C=1\nENABLE_C=true\n'), {
    ENABLE_A: 'true', ENABLE_B: 'x # y', ENABLE_C: 'true',
  });
});
test('a plain flag is on only for the exact string true; 1, TRUE and yes are off, as in the code', () => {
  for (const v of ['1', 'TRUE', 'yes', 'True']) {
    assert.deepEqual(compareSlots(SRC, 'ENABLE_PLAIN=true\nENABLE_SLOTTY=true\nENABLE_OTHER=true\n', `ENABLE_PLAIN=${v}\nENABLE_SLOTTY=true\nENABLE_OTHER=true\n`).map((x) => x.flag), ['ENABLE_PLAIN']);
  }
});
test('plain flag unset on staging and false on prod is no difference', () => {
  assert.deepEqual(compareSlots(SRC, 'ENABLE_SLOTTY=true\nENABLE_OTHER=true\n', 'ENABLE_PLAIN=false\nENABLE_SLOTTY=true\nENABLE_OTHER=true\n'), []);
});
test('CLI: accepted differences pass, unaccepted fail, values are never printed', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ef-'));
  const w = (n, c) => { fs.writeFileSync(path.join(d, n), c); return path.join(d, n); };
  const src = w('f.ts', SRC), stg = w('s.env', 'ENABLE_PLAIN=true\nENABLE_SECRETISH=supersecretvalue\n'), prod = w('p.env', 'ENABLE_PLAIN=true\n');
  const bad = spawnSync('node', [path.join('scripts', 'deploy', 'effective-flags.mjs'), src, stg, prod], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FLAG_DIFFERS ENABLE_SLOTTY staging=on prod=off slot-aware-default NOT_ACCEPTED/);
  assert.doesNotMatch(bad.stdout, /supersecretvalue/);
  const acc = w('a.json', JSON.stringify(['ENABLE_SLOTTY', 'ENABLE_OTHER'].map((flag) => ({ flag, staging: 'on', prod: 'off', reason: 'r', tracker: 'T' }))));
  const good = spawnSync('node', [path.join('scripts', 'deploy', 'effective-flags.mjs'), src, stg, prod, acc], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stdout);
  assert.match(good.stdout, /ACCEPTED \(T: r\)/);
});

test('a switch proven in production with no line is on in both slots; a false line turns it off (OD-321)', () => {
  const src = `A: provenFlagDefault('ENABLE_PROVEN')`;
  assert.deepEqual(compareSlots(src, '', ''), []);
  assert.deepEqual(compareSlots(src, '', 'ENABLE_PROVEN=false\n').map((x) => [x.flag, x.staging, x.prod]), [['ENABLE_PROVEN', 'on', 'off']]);
});

test('early-page join: the pre-flight sees the site difference in the real code and the real list accepts it (W1-20)', () => {
  const src = fs.readFileSync('scraper/src/config/feature-flags.ts', 'utf8');
  const diff = compareSlots(src, '', '').find((d) => d.flag === 'ENABLE_EARLY_PAGE_JOIN');
  assert.deepEqual(diff, { flag: 'ENABLE_EARLY_PAGE_JOIN', staging: 'on', prod: 'off', slotAware: true });
  const accepted = JSON.parse(fs.readFileSync('docs/ops/accepted-flag-differences.json', 'utf8')).find((e) => e.flag === diff.flag);
  assert.deepEqual([accepted?.staging, accepted?.prod], [diff.staging, diff.prod]);
});
