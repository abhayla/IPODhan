import test from 'node:test';
import assert from 'node:assert/strict';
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
  assert.deepEqual(d.map((x) => [x.flag, x.staging, x.prod]), [['ENABLE_PLAIN', 'on', 'unset']]);
});
test('parseEnv handles export, quotes and comments', () => {
  assert.deepEqual(parseEnv('# c\nexport ENABLE_A="true"\nENABLE_B=x\n'), { ENABLE_A: 'true', ENABLE_B: 'x' });
});
