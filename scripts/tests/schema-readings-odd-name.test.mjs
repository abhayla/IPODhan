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
// Second part of the clause: after stripping ASCII, any remaining letter or digit is a non-ASCII word character.
const wordPart = line.includes(`regexp_replace(\${col}, '[\\\\x00-\\\\x7F]', '', 'g') ~ '\\\\w'`);
const nonAsciiWord = (v) => /[\p{L}\p{N}_]/u.test(v.replace(/[\x00-\x7F]/g, ''));
const isOdd = (v) => v !== v.trim() || re.test(v) || nonAsciiWord(v);

test('odd clause flags whitespace-like and control characters', () => {
  for (const bad of ['A B', 'A B', 'A​B', 'A﻿B', 'A\tB', 'A\u0000B', 'A　B', 'A B']) {
    assert.equal(isOdd(bad), true, JSON.stringify(bad));
  }
});

test('odd clause leaves legitimate non-ASCII names alone (Leela Palaces curly quotes, bullets, rupee, dashes)', () => {
  for (const ok of ['Leela ’Palaces’ Hotels', 'Fund • Mgr', 'ITC – Hotels', 'Rs₹ Corp', 'Plain Name Ltd']) {
    assert.equal(isOdd(ok), false, JSON.stringify(ok));
  }
});

test('the clause still trims-checks (btrim comparison kept)', () => {
  assert.ok(line.includes('<> btrim('));
});

test('non-ASCII letters stay odd: JS \\b is ASCII-only, Postgres \\y is not, so such a name can key differently (A54 review B1)', () => {
  assert.ok(wordPart, 'the clause must keep the non-ASCII word character part');
  for (const bad of ['Caf\u00e9 India Ltd', 'co\u00e9 ltd', '\u65e5\u672c Ltd']) assert.equal(isOdd(bad), true, JSON.stringify(bad));
});
