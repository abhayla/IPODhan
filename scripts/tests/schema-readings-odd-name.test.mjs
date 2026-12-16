// A54: the ODD_WHITESPACE reading in schema-readings.yml flags whitespace-like characters, not legitimate non-ASCII names.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const yml = readFileSync(new URL('../../.github/workflows/schema-readings.yml', import.meta.url), 'utf8');
const line = yml.split('\n').find((l) => l.includes('const odd = '));
assert.ok(line, 'const odd line not found in schema-readings.yml');
// The class sits between the single quotes after "~ " in the SQL; Postgres and JS read \xNN and \uNNNN the same way.
const cls = line.match(/~ '(\[[^']+\])'/)?.[1];
assert.ok(cls, 'cannot read the regex class from the odd clause');
const re = new RegExp(cls.replace(/\\\\/g, '\\'));

test('odd clause flags whitespace-like and control characters', () => {
  for (const bad of ['A B', 'A B', 'A​B', 'A﻿B', 'A\tB', 'A\u0000B', 'A　B', 'A B']) {
    assert.equal(re.test(bad), true, JSON.stringify(bad));
  }
});

test('odd clause leaves legitimate non-ASCII names alone (Leela Palaces curly quotes, accents, rupee, dashes)', () => {
  for (const ok of ['Leela ’Palaces’ Hotels', 'Café India Ltd', 'ITC – Hotels', 'Rs₹ Corp', 'Plain Name Ltd']) {
    assert.equal(re.test(ok), false, JSON.stringify(ok));
  }
});

test('the clause still trims-checks (btrim comparison kept)', () => {
  assert.ok(line.includes('<> btrim('));
});
