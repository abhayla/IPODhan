import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const tool = readFileSync(resolve(root, 'scraper/scripts/repair-provenance-for-absent-values.ts'), 'utf8');
const invariant = readFileSync(resolve(root, 'scripts/lib/repair-invariants/provenance-parent-not-null.mjs'), 'utf8');
const workflow = readFileSync(resolve(root, '.github/workflows/repair-provenance-absent.yml'), 'utf8');

describe('provenance repair never deletes an ADMIN hold (OD-121)', () => {
  it('the delete plan query excludes source ADMIN', () => {
    expect(tool).toContain("fs.source <> 'ADMIN'");
  });
  it('the invariant that sizes and proves the repair excludes source ADMIN', () => {
    expect(invariant).toContain("fs.source <> 'ADMIN'");
  });
  it('the workflow refuses a served tool that lacks the exclusion', () => {
    expect(workflow).toContain("fs.source <> 'ADMIN'");
    expect(workflow).toMatch(/REFUSED: .*ADMIN holds/);
  });

  it('ipo_details is joined on its ipo_id foreign key, not its own id (review W1)', () => {
    expect(invariant).toContain("table === 'ipo_details' ? 'ipo_id' : 'id'");
    expect(tool).toContain("table === 'ipo_details' ? 'ipo_id' : 'id'");
  });
});
