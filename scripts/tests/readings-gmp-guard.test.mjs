// E-gmp-readings-guard (OD-172): the *-readings.yml workflows run on a PUBLIC repo, so their logs are public. A row printed
// whole (`to_jsonb(x)`, `SELECT *`, `alias.*`) can carry a GMP column. Every such print must be filtered: the query excludes gmp
// (`!~* 'gmp'`), the printed object goes through `noGmp(`, or the file is listed below with the reason its tables hold no GMP column.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WORKFLOWS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', '.github', 'workflows');
const WINDOW = 12;
const WHOLE_ROW = /to_jsonb\(|SELECT\s+\*|\b[a-z]\.\*/i;
const FILTERED = /noGmp\(|!~\*\s*'gmp'/;

/** Closed table lists, checked against the schema column names below. */
export const GMP_FREE_FILES = {
  'schema-readings.yml': { tables: ['promoters', 'peer_companies', 'ipo_intermediaries', 'ipo_risk_factors', 'ipo_slug_redirects'],
    reason: 'whole-row prints read only the child tables named in its closed `checks` list and the slug redirect table; none has a GMP column' },
};

/** Pure: lines holding a whole-row print with no GMP filter within WINDOW lines either side. */
export function unfilteredWholeRowPrints(text) {
  const lines = text.split('\n');
  const bad = [];
  lines.forEach((line, i) => {
    if (!WHOLE_ROW.test(line)) return;
    const near = lines.slice(Math.max(0, i - WINDOW), i + WINDOW + 1).join('\n');
    if (!FILTERED.test(near)) bad.push({ line: i + 1, text: line.trim().slice(0, 140) });
  });
  return bad;
}

const readingFiles = fs.readdirSync(WORKFLOWS).filter((f) => /readings\.yml$/.test(f));

test('there are readings workflows to guard', () => {
  assert.ok(readingFiles.length >= 5, readingFiles.join(','));
});

for (const f of readingFiles) {
  test(`${f}: every whole-row print is GMP-filtered or the file is listed as GMP-free`, () => {
    const bad = unfilteredWholeRowPrints(fs.readFileSync(path.join(WORKFLOWS, f), 'utf8'));
    if (GMP_FREE_FILES[f]) return;
    assert.deepEqual(bad, [], `${f}: whole-row prints with no gmp filter (OD-172, public logs): ${JSON.stringify(bad)}`);
  });
}

test('the GMP-free listing is true: no listed table has a gmp column in the schema', () => {
  const schema = fs.readFileSync(path.join(WORKFLOWS, '..', '..', 'packages', 'shared', 'src', 'db', 'schema.ts'), 'utf8');
  for (const [file, { tables }] of Object.entries(GMP_FREE_FILES)) {
    assert.ok(readingFiles.includes(file), `${file} no longer exists: remove it from GMP_FREE_FILES`);
    for (const t of tables) {
      const start = schema.indexOf(`'${t}',`);
      assert.ok(start >= 0, `table ${t} not found in schema.ts`);
      const block = schema.slice(start, schema.indexOf('\n);', start) > 0 ? schema.indexOf('\n);', start) : start + 4000);
      assert.ok(!/gmp/i.test(block), `table ${t} (listed GMP-free for ${file}) has a gmp column`);
    }
  }
});

test('mutation: an unfiltered to_jsonb print is caught, a noGmp-filtered one is not', () => {
  const bad = "const r = await c.query('SELECT to_jsonb(i) AS row FROM ipos i');\nconsole.log(JSON.stringify(r.rows[0].row));";
  assert.equal(unfilteredWholeRowPrints(bad).length, 1);
  const good = "const r = await c.query('SELECT to_jsonb(i) AS row FROM ipos i');\nconsole.log(JSON.stringify(noGmp(r.rows[0].row)));";
  assert.equal(unfilteredWholeRowPrints(good).length, 0);
  assert.equal(unfilteredWholeRowPrints("SELECT d.* FROM ipo_details d").length, 1);
});
