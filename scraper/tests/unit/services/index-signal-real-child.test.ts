/**
 * E-W7-followup: the SIGTERM/SIGINT listener that src/index.ts installs at load, proven in a real child process
 * (no source-text regex). The child loads the real index.ts (its entrypoint guard keeps main() from running),
 * records one shadow write and idles; the parent signals it and reads what the child did.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const scraperRoot = path.resolve(__dirname, '../../..');
const tsxEsm = createRequire(import.meta.url).resolve('tsx/esm');
const childFile = path.join(scraperRoot, 'tests/unit/services/fixtures/index-signal-child.ts');

interface ChildResult { code: number | null; signal: NodeJS.Signals | null; out: string }

function runChild(signal: NodeJS.Signals, mode: 'bare' | 'job'): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    // `node --import tsx` (no tsx launcher in between) so the signal reaches the child itself, as it does under pm2
    const child = spawn(process.execPath, ['--import', tsxEsm, childFile], {
      cwd: scraperRoot,
      env: { ...process.env, CHILD_MODE: mode, TSX_TSCONFIG_PATH: path.join(scraperRoot, 'tsx.tsconfig.json') },
    });
    let out = '';
    let sent = false;
    const onData = (d: Buffer): void => {
      out += d.toString();
      if (!sent && out.includes('CHILD_READY')) { sent = true; child.kill(signal); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (d: Buffer) => { out += d.toString(); });
    const guard = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`child hung; output so far: ${out.slice(-800)}`)); }, 40_000);
    child.on('error', reject);
    child.on('close', (code, sig) => { clearTimeout(guard); resolve({ code, signal: sig, out }); });
  });
}

const summaryLines = (out: string): number => out.split('\n').filter((l) => l.includes('[write-gate shadow] would-refuse counts')).length;

describe('index.ts signal listener, real child process', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('%s with no job handler: counters flushed once, then the child dies by that signal', async (signal) => {
    const r = await runChild(signal, 'bare');
    expect(r.signal).toBe(signal);
    expect(summaryLines(r.out), r.out.slice(-600)).toBe(1);
  }, 45_000);

  it('SIGTERM with a job handler: the job owns the exit (code 130) and the summary is still logged exactly once', async () => {
    const r = await runChild('SIGTERM', 'job');
    expect(r.signal).toBeNull();
    expect(r.code).toBe(130);
    expect(summaryLines(r.out), r.out.slice(-600)).toBe(1);
  }, 45_000);
});
