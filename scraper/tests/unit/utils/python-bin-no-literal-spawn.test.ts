import { describe, expect, it } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { deployVenvPython, pythonBin, resolvePythonBin } from '../../../src/utils/python-bin';

const SCRAPER = path.resolve(__dirname, '../../..');
const ROOTS = ['src', 'scripts'].map((d) => path.join(SCRAPER, d));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return full.endsWith('.ts') ? [full] : [];
  });
}

describe('deployVenvPython (readers outside the wake script)', () => {
  const ok = () => true;
  it('finds the slot venv from a staging release path', () => {
    expect(deployVenvPython({}, '/var/www/ipodhan/releases-staging/20261214-005739-3121a9a9/scraper', ok)).toBe(
      '/var/www/ipodhan/shared/venv/staging/bin/python'
    );
  });
  it('finds the prod venv from the plain releases dir', () => {
    expect(deployVenvPython({}, '/var/www/ipodhan/releases/20261214-005739-3121a9a9/scraper', ok)).toBe(
      '/var/www/ipodhan/shared/venv/prod/bin/python'
    );
  });
  it('DEPLOY_SLOT wins over the directory name', () => {
    expect(deployVenvPython({ DEPLOY_SLOT: 'staging' }, '/var/www/ipodhan/releases/r/scraper', ok)).toBe(
      '/var/www/ipodhan/shared/venv/staging/bin/python'
    );
  });
  it('is null when the venv is missing or the path is not a release path', () => {
    expect(deployVenvPython({}, '/var/www/ipodhan/releases-staging/r/scraper', () => false)).toBeNull();
    expect(deployVenvPython({}, '/home/user/IPODhan/scraper', ok)).toBeNull();
  });
  it('an explicit PYTHON_BIN is pinned and wins; nothing found is plain python, not pinned', () => {
    expect(resolvePythonBin({ PYTHON_BIN: '/x/python' })).toEqual({ bin: '/x/python', pinned: true, releaseWithoutVenv: false });
    expect(resolvePythonBin({ PYTHON_BIN: '' }, '/', '/')).toEqual({ bin: 'python', pinned: false, releaseWithoutVenv: false });
  });
});

describe('resolvePythonBin on a real release layout (the `current` symlink case)', () => {
  function layout() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'pybin-'));
    const rel = path.join(root, 'releases-staging', '20261214-000000-abc', 'scraper', 'src', 'utils');
    mkdirSync(rel, { recursive: true });
    mkdirSync(path.join(root, 'shared', 'venv', 'staging', 'bin'), { recursive: true });
    const real = path.join(root, 'shared', 'venv', 'staging', 'bin', 'python3.real');
    writeFileSync(real, '#!/bin/sh\n');
    chmodSync(real, 0o755);
    symlinkSync(real, path.join(root, 'shared', 'venv', 'staging', 'bin', 'python'));
    symlinkSync(path.join(root, 'releases-staging', '20261214-000000-abc'), path.join(root, 'current-staging'));
    return { root, rel };
  }
  it('resolves through a cwd that is the current symlink, and keeps bin/python itself unresolved', () => {
    const { root, rel } = layout();
    const r = resolvePythonBin({}, path.join(root, 'current-staging', 'scraper'), '/nonexistent');
    expect(r.pinned).toBe(true);
    expect(r.bin).toBe(path.join(realpathOf(root), 'shared', 'venv', 'staging', 'bin', 'python'));
    expect(r.bin.endsWith('python3.real')).toBe(false);
    expect(resolvePythonBin({}, '/', rel).bin).toBe(r.bin);
  });
  it('reports a release without its venv, and a hostile DEPLOY_SLOT cannot leave shared/venv', () => {
    const { root } = layout();
    const cwd = path.join(root, 'current-staging', 'scraper');
    const r = resolvePythonBin({ DEPLOY_SLOT: '../x' }, cwd, '/nonexistent');
    expect(r.bin).toContain('/shared/venv/staging/bin/python');
    const none = resolvePythonBin({ DEPLOY_SLOT: 'prod' }, cwd, '/nonexistent');
    expect(none).toEqual({ bin: 'python', pinned: false, releaseWithoutVenv: true });
  });
});

function realpathOf(p: string): string {
  return require('fs').realpathSync(p);
}

describe('pythonBin', () => {
  it('returns the trimmed PYTHON_BIN, and plain python when it is unset or blank', () => {
    expect(pythonBin({ PYTHON_BIN: ' /srv/venv/bin/python ' })).toBe('/srv/venv/bin/python');
    expect(pythonBin({ PYTHON_BIN: '   ' })).toBe('python');
    expect(pythonBin({})).toBe('python');
  });

  // Class guard: production 2026-12-13, the anchor reader spawned the literal `python` and failed
  // with "nice: 'python': No such file or directory" while the other readers honoured PYTHON_BIN.
  it('no file under scraper/src or scraper/scripts hands a literal python binary to a spawn call', () => {
    // The filing extractor's one deliberate `python3` retry (spawnExtractor, only when PYTHON_BIN is
    // unset) goes through its own function and is not matched here.
    const offenders = ROOTS.flatMap(sourceFiles).filter((file) =>
      /(withLowPriority|spawnSync|spawn|execFile|execFileSync)\(\s*['"]python3?['"]/.test(
        readFileSync(file, 'utf8')
      )
    );
    expect(offenders.map((f) => path.relative(SCRAPER, f))).toEqual([]);
  });
});
