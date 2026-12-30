import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper, no types
import { pdfFromZip } from '../../doc-readers/doc-fetch.mjs';

describe('pdfFromZip', () => {
  // ANCHOR_TEMPSENS.zip from NSE: the folder inside is read-only, and CI (not root) could not remove it.
  it('takes the PDF out of a zip whose folder is read-only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zip-test-'));
    try {
      const make = [
        'import sys, zipfile',
        'z = zipfile.ZipFile(sys.argv[1], "w")',
        'd = zipfile.ZipInfo("letter/"); d.create_system = 3; d.external_attr = (0o40500 << 16) | 0x10; z.writestr(d, "")',
        'f = zipfile.ZipInfo("letter/a.pdf"); f.create_system = 3; f.external_attr = 0o100400 << 16; z.writestr(f, "%PDF-1.4")',
      ].join('\n');
      execFileSync(process.env.PYTHON || 'python3', ['-I', '-c', make, join(dir, 'in.zip')]);
      expect(pdfFromZip(readFileSync(join(dir, 'in.zip'))).toString()).toBe('%PDF-1.4');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
