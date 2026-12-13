import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';
import { pythonBin } from '../../../src/utils/python-bin';

const SRC = path.resolve(__dirname, '../../../src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

describe('pythonBin', () => {
  it('returns the trimmed PYTHON_BIN, and plain python when it is unset or blank', () => {
    expect(pythonBin({ PYTHON_BIN: ' /srv/venv/bin/python ' })).toBe('/srv/venv/bin/python');
    expect(pythonBin({ PYTHON_BIN: '   ' })).toBe('python');
    expect(pythonBin({})).toBe('python');
  });

  // Class guard: production 2026-12-13, the anchor reader spawned the literal `python` and failed
  // with "nice: 'python': No such file or directory" while the other readers honoured PYTHON_BIN.
  it('no reader hands a literal python binary to withLowPriority or spawnSync', () => {
    const offenders = sourceFiles(SRC).filter((file) =>
      /(withLowPriority|spawnSync|spawn|execFile|execFileSync)\(\s*['"]python3?['"]/.test(
        readFileSync(file, 'utf8')
      )
    );
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
