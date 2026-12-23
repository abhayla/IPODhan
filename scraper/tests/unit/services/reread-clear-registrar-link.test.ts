/**
 * E-registrar-id-unknown-name (review B1): clearing `ipos.registrar` (a re-read or a wrong-document repair) must
 * clear `registrar_id` too, or the page keeps showing the removed registrar from the linked row.
 */
import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { clearIpoColumnsForRereadAnswer } from '../../../src/services/data-persister.js';

async function statements(columns: string[], rows: unknown[] = [{ id: 'ipo-1' }]): Promise<string[]> {
  const run: string[] = [];
  const tx = {
    execute: async (q: Parameters<PgDialect['sqlToQuery']>[0]) => {
      run.push(new PgDialect().sqlToQuery(q).sql.replace(/\s+/g, ' '));
      return { rows };
    },
  };
  await clearIpoColumnsForRereadAnswer(tx as never, 'ipo-1', columns);
  return run;
}

const linkClears = (run: string[]) => run.filter((s) => s.includes('SET registrar_id = NULL'));

describe('clearing the registrar name clears its link', () => {
  it('nulls registrar_id, leaving an admin-held one alone', async () => {
    const [clear] = linkClears(await statements(['registrar']));
    expect(clear).toContain('NOT EXISTS');
    expect(clear).toContain("field_name = 'registrarId'");
  });

  it('does not touch the link when no name was cleared', async () => {
    expect(linkClears(await statements(['registrar'], []))).toHaveLength(0);
  });
});
