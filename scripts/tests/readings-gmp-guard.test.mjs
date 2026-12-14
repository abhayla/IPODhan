// E-gmp-readings-guard (OD-172): the *-readings.yml workflows run on a PUBLIC repo, so their logs are public. A row printed
// whole (`to_jsonb(x)`, `SELECT *`, `alias.*`) can carry a GMP column. Every such print must be filtered: the query excludes gmp
// (`!~* 'gmp'`), the printed object goes through `noGmp(`, or the file is listed below with the reason its tables hold no GMP column.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const WORKFLOWS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', '.github', 'workflows');
const WINDOW = 12;
const WHOLE_ROW = /to_jsonb\(|row_to_json\(|json_agg\(|jsonb_agg\(|SELECT\s+\*|\b[a-z_][a-z0-9_]*\.\*|gmp_[a-z_]+/i;
const FILTERED = /noGmp\(|!~\*\s*'gmp'/;
const GMP_COLUMN = /gmp_[a-z_]+/i;

/** Closed table lists, checked against the schema column names below. */
// `prints` PINS the allowed whole-row lines (trimmed text, in order): a new or changed print in a listed file fails.
export const GMP_FREE_FILES = {
  'schema-readings.yml': {
    tables: ['promoters', 'peer_companies', 'ipo_intermediaries', 'ipo_risk_factors', 'ipo_slug_redirects'],
    reason: 'whole-row prints read only the child tables named in its closed `checks` list; none has a GMP column',
    prints: [
      "`SELECT to_jsonb(t) AS row FROM ${table} t WHERE (${key}) IN (SELECT ${key} FROM ${table} GROUP BY ${key} HAVING count(*) > 1) ORDER BY ${key} LIMIT 20`",
      "const sample = await client.query(`SELECT i.slug, d.* FROM (${grouped}) d LEFT JOIN ipos i ON i.id = d.ipo_id ORDER BY d.n DESC, i.slug LIMIT 40`);",
      "const stuck = await client.query(`SELECT i.slug, d.* FROM (SELECT ${scope}, (${key}) AS would_be_key, count(*)::int AS n FROM ${table} GROUP BY ${scope}, (${key}) HAVING count(*) > 1 AND ((${conflict}) OR (${key}) = '')) d LEFT JOIN ipos i ON i.id = d.ipo_id ORDER BY i.slug`);",
    ],
  },
};

/** Pure: whole-row prints with no GMP filter within WINDOW lines either side. A `gmp_` column name is never cleared by a filter. */
export function unfilteredWholeRowPrints(text) {
  const lines = text.split('\n');
  const hits = new Set();
  lines.forEach((line, i) => { if (WHOLE_ROW.test(line)) hits.add(i); });
  // `SELECT` and `*` on separate lines: match across newlines on the whole text and map back to the line of the SELECT.
  for (const m of text.matchAll(/SELECT\s+\*/gi)) hits.add(text.slice(0, m.index).split('\n').length - 1);
  const bad = [];
  for (const i of [...hits].sort((x, y) => x - y)) {
    const near = lines.slice(Math.max(0, i - WINDOW), i + WINDOW + 1).join('\n');
    if (GMP_COLUMN.test(lines[i]) || !FILTERED.test(near)) bad.push({ line: i + 1, text: lines[i].trim() });
  }
  return bad;
}

const readingFiles = fs.readdirSync(WORKFLOWS).filter((f) => /reading(s)?\.yml$/.test(f));

test('there are readings workflows to guard', () => {
  assert.ok(readingFiles.length >= 5, readingFiles.join(','));
});

for (const f of readingFiles) {
  test(`${f}: every whole-row print is GMP-filtered or the file is listed as GMP-free`, () => {
    const bad = unfilteredWholeRowPrints(fs.readFileSync(path.join(WORKFLOWS, f), 'utf8'));
    const pinned = GMP_FREE_FILES[f]?.prints ?? [];
    assert.deepEqual(bad.map((b) => b.text), pinned,
      `${f}: whole-row prints with no gmp filter that are not pinned in GMP_FREE_FILES (OD-172, public logs): ${JSON.stringify(bad)}`);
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

test('mutation: the other print shapes are caught too', () => {
  for (const bad of ["SELECT row_to_json(ip) FROM ipos ip", "SELECT jsonb_agg(x) FROM ipos x", "SELECT ip.* FROM ipos ip", "SELECT gmp_price FROM ipo_details",
    "SELECT\n  *\nFROM ipos"]) {
    const found = unfilteredWholeRowPrints(bad);
    assert.equal(found.length, 1, bad);
  }
  assert.equal(unfilteredWholeRowPrints("SELECT x.* FROM t x WHERE c !~* 'gmp'").length, 0);
});

test('mutation: a gmp_ column is not cleared by an unrelated gmp filter; an edit past character 140 of a pinned line fails the pin', () => {
  assert.equal(unfilteredWholeRowPrints("SELECT gmp_price FROM ipo_details WHERE x !~* 'gmp'").length, 1);
  const real = fs.readFileSync(path.join(WORKFLOWS, 'schema-readings.yml'), 'utf8');
  const tail = GMP_FREE_FILES['schema-readings.yml'].prints[2];
  const edited = unfilteredWholeRowPrints(real.replace(tail, tail + ', to_jsonb(i)')).map((b) => b.text);
  assert.notDeepEqual(edited, GMP_FREE_FILES['schema-readings.yml'].prints);
});

test('mutation: a listed file with one extra print fails the pin', () => {
  const real = fs.readFileSync(path.join(WORKFLOWS, 'schema-readings.yml'), 'utf8');
  const extra = unfilteredWholeRowPrints(real + "\nawait client.query('SELECT to_jsonb(i) AS row FROM ipos i');");
  assert.equal(extra.length, GMP_FREE_FILES['schema-readings.yml'].prints.length + 1);
});

test('mutation: an unfiltered to_jsonb print is caught, a noGmp-filtered one is not', () => {
  const bad = "const r = await c.query('SELECT to_jsonb(i) AS row FROM ipos i');\nconsole.log(JSON.stringify(r.rows[0].row));";
  assert.equal(unfilteredWholeRowPrints(bad).length, 1);
  const good = "const r = await c.query('SELECT to_jsonb(i) AS row FROM ipos i');\nconsole.log(JSON.stringify(noGmp(r.rows[0].row)));";
  assert.equal(unfilteredWholeRowPrints(good).length, 0);
  assert.equal(unfilteredWholeRowPrints("SELECT d.* FROM ipo_details d").length, 1);
});
