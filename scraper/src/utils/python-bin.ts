/**
 * The Python the scraper's readers run under.
 *
 * The deploy sets PYTHON_BIN to the slot's virtualenv Python; the server has no bare `python` on
 * PATH. A reader that spawns the literal `python` works on a developer machine and fails on the
 * server with `nice: 'python': No such file or directory` (production, 2026-12-13, anchor reader).
 * Every reader takes its binary from here.
 */
import { accessSync, constants, realpathSync } from 'node:fs';

export function pythonBin(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): string {
  return resolvePythonBin(env, cwd).bin;
}

/**
 * Where the deploy keeps a slot's venv Python, found from the release the process runs in:
 * `<root>/releases[-<slot>]/<release>/...` -> `<root>/shared/venv/<slot>/bin/python`. Pure: the
 * file checks are injected. The path is built from the PHYSICAL release path (callers pass a
 * realpath), never through the `current` symlink, which Python collapses as text and so loses its
 * venv (OCR failed on 26 of 59 documents that way, 2026-12-13).
 */
export function deployVenvPython(
  env: NodeJS.ProcessEnv,
  physicalCwd: string,
  isExecutable: (p: string) => boolean
): string | null {
  const parts = physicalCwd.split('/');
  for (let i = parts.length - 1; i > 0; i--) {
    const m = /^releases(?:-(staging|prod))?$/.exec(parts[i]);
    if (!m) continue;
    const slot = env.DEPLOY_SLOT?.trim() || m[1] || 'prod';
    const candidate = `${parts.slice(0, i).join('/')}/shared/venv/${slot}/bin/python`;
    return isExecutable(candidate) ? candidate : null;
  }
  return null;
}

/**
 * The reader's Python and whether it is pinned (PYTHON_BIN, or the deploy venv found from where the
 * process runs). A tool run outside scripts/scraper-wake.sh (a repair workflow, a manual run) has no
 * PYTHON_BIN, and the server has no bare `python`; resolving the venv here makes every reader take the
 * same path the wake script hands it, so a tool reads documents exactly as the live cycle does.
 */
export function resolvePythonBin(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): { bin: string; pinned: boolean } {
  const explicit = env.PYTHON_BIN?.trim();
  if (explicit) return { bin: explicit, pinned: true };
  let venv: string | null = null;
  try {
    venv = deployVenvPython(env, realpathSync(cwd), (p) => {
      try {
        accessSync(p, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    venv = null;
  }
  return venv ? { bin: venv, pinned: true } : { bin: 'python', pinned: false };
}

/**
 * True when a recorded failure says the reader's program could not be started at all: `nice`
 * could not exec the interpreter (`nice: 'python': No such file or directory`). No byte of the
 * document was read, so the failure says nothing about the document (OD-194).
 */
export function readerNeverStarted(recordedError: string | null | undefined): boolean {
  if (!recordedError) return false;
  return /\bnice: .{0,200}?(no such file or directory|not found)/i.test(recordedError);
}

/** OD-194: how many reads that never started are re-admitted for one document before it waits. */
export const READER_NEVER_STARTED_CAP = 3;
